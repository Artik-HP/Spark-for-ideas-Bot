const { AsyncLocalStorage } = require("async_hooks");
const path = require("path");
const config = require("../../src/config");
const files = require("../../src/platform/files");
const { AppError, describeFailure } = require("./errors");
const { SPEC: SETTINGS_SPEC, createSettings, toConfig } = require("./settings");
const { createKeyStore } = require("./key-store");
const { createModels } = require("./models");
const { createUsageHistory } = require("./usage-history");
const { parseCommand } = require("./commands");
const { createLab } = require("./lab");
const { TEXT_WORKS, textRequest } = require("./text-works");

// Everything the window can ask for. Each action is { spec, run }: the argument rules (src/companion/args.js) and the
// function over the shared core. No Electron here, so the tests call the same actions in plain Node.

// One local person in one private chat.
const ME = "1";
const MAX_TEXT = 8000;

// A text of the person keeps its line breaks; control characters are dropped.
const text = (max = MAX_TEXT) => ({
  type: "custom",
  parse(raw) {
    if (typeof raw !== "string") return { ok: false, error: "text must be a string" };

    const value = Array.from(raw.replace(/\r\n?/g, "\n")).filter((char) => char >= " " || char === "\n" || char === "\t").join("").trim();

    if (!value) return { ok: false, error: "text must not be empty" };
    return value.length > max ? { ok: false, error: `text is too long (max ${max} characters)` } : { ok: true, value };
  }
});

// A picture as the page has drawn it. Only its beginning is looked at: the rest is for the model.
const PICTURE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]{20}/;
const picture = {
  type: "custom",
  parse(raw) {
    if (typeof raw !== "string" || !PICTURE.test(raw)) return { ok: false, error: "image must be a data URL" };
    return raw.length * 0.75 > config.MAX_IMAGE_BYTES ? { ok: false, error: "image is too large" } : { ok: true, value: raw };
  }
};
// A recording: WAV, the one format every speech model takes.
const recording = {
  type: "custom",
  parse(raw) {
    const head = raw instanceof Uint8Array ? String.fromCharCode(...raw.subarray(0, 4), ...raw.subarray(8, 12)) : "";

    if (head !== "RIFFWAVE") return { ok: false, error: "audio must be WAV" };
    return raw.length > config.MAX_AUDIO_BYTES ? { ok: false, error: "audio is too large" } : { ok: true, value: raw };
  }
};
const LONG_TEXT_MS = 120000;
const ABOUT_PICTURE = "Что на изображении? Опиши важные детали и ответь по сути.";

async function createApp({ dataDir, cipher, timeZone = "", baseUrl = "", version = "", coreVersion = "", notify = () => {} }) {
  const file = (name) => path.join(dataDir, name);

  files.makeParent(file("settings.json"));

  const settings = createSettings(file("settings.json"));
  const keys = createKeyStore({ filename: file("key.bin"), cipher });

  await keys.load();

  // Before the core is loaded: it opens its files at once.
  const applyConfig = () => config.configure(toConfig(settings.get(), { memoryFile: file("chat.json"), key: keys.value(), timeZone, baseUrl }));

  applyConfig();

  const core = require("../../src/core");
  const { bank, cards, requests, modes, spark: engine } = core;
  const store = core.store.getStore();
  const tastes = core.profile.createProfiles();
  const running = new AsyncLocalStorage();
  // Which window asks: its "Отменить" is about its own question.
  const asking = new AsyncLocalStorage();
  const models = createModels({ filenames: { text: file("models.json"), speech: file("speech-models.json") }, baseUrl: () => config.OPENROUTER_BASE_URL, key: () => keys.value() });
  const history = createUsageHistory(file("usage-history.json"));
  const usage = core.openrouter.usageMeter;

  // The bot checks here whether the person is still logged in; the application checks whether the answer is still
  // wanted. The core asks before every paid step and before it writes the answer into the talk.
  core.session.provideSession({
    checkContext() {
      if (running.getStore()?.cancelled) throw new AppError("CANCELLED", "Ответ отменён.");
    },
    contextUserId: () => null,
    isOwner: () => true,
    ownTimeZone: () => true,
    client: () => ({ title: "Spark Ideas (Windows)", place: "приложении для Windows" })
  });

  core.lifecycle.resetModules();
  core.lifecycle.registerModule("chatMemory", core.memory.lifecycleHooks);
  core.lifecycle.registerModule("sparkHistory", { forgetChat: (chatId) => core.history.forget(chatId) });
  // The names are those of the bot (src/bot.js): they are the sections of the /export file.
  core.lifecycle.registerModule("facts", core.tools.lifecycleHooks);
  core.lifecycle.registerModule("ideaBank", { exportData: ({ userId }) => bank.exportFor(store, userId) });
  core.lifecycle.registerModule("sparkProfile", core.profile.lifecycleHooks);
  core.lifecycle.registerModule("reminders", core.reminders.lifecycleHooks);
  core.lifecycle.registerModule("dailySpark", core.reminders.dailyHooks);

  // A file held by another program stops the start here, before anything is written over it.
  store.open();
  core.reminders.returnShownReminders(store);

  const writer = core.deferred.createDeferredWriter({ store });

  try {
    core.history.persistTo({ store, writer });
    usage.persistTo({ store, writer });
  } catch (error) {
    core.logger.error("Working state was not restored:", error);
  }

  const daily = core.reminders.dailyOf(store, ME);

  // The person has moved to another time zone: nine o'clock is nine o'clock there.
  if (daily && (daily.timeZone || "") !== (config.BOT_TIMEZONE || "")) {
    core.reminders.setDaily(store, { chatId: ME, userId: ME, time: daily.time, timeZone: config.BOT_TIMEZONE }, Date.now());
  }

  const reminders = core.reminders.startReminderScheduler({
    store,
    // Whoever shows it says whether it may still be missed: then it waits in the file for an answer.
    send: async (chatId, message, item) => notify({ kind: "reminder", text: message, reminder: { id: item.id, text: item.text, idea: item.ideaId || null } }),
    isAllowed: async () => true,
    deliverDaily: async () => {
      const card = drawSpark({});
      const forgotten = bank.forgottenFor(store, ME, ME);

      notify({
        kind: "daily",
        code: card.code,
        text: card.ingredients.map(({ value }) => value).join(" · "),
        forgotten: forgotten && { id: forgotten.id, title: forgotten.title, days: forgotten.days }
      });
      if (forgotten) bank.markRevisitedFor(store, ME, ME, forgotten.id);
    }
  });

  // ---------------------------------------------------------------- answers of the model

  // The unfinished ones: the running one and those that wait for it.
  const tasks = new Set();
  let queue = Promise.resolve();

  const person = () => ({ id: Number(ME), first_name: settings.get().name });

  function requireKey() {
    if (!keys.value()) throw new AppError("NO_KEY", describeFailure({ code: "NO_KEY" }).message);
  }

  // The usual question: it goes into the talk, with its functions and memory.
  async function talk(build) {
    let ideas = [];
    let cut = false;

    requireKey();
    const reply = await core.engine.respond(ME, build(), person(), { type: "private", onIdeas: (shown) => { ideas = shown; }, onCut: () => { cut = true; } });

    return { text: reply, ideas, cut };
  }

  async function answer(work, fallback) {
    try {
      return await work();
    } catch (error) {
      const problem = describeFailure(error);

      if (problem.code === "CANCELLED" || !fallback) throw error;

      // The person still gets something to work with, and is told why it is not the model's answer.
      core.logger.warn("AI answer replaced by a local sketch:", error);
      return { text: fallback(), ideas: [], local: true, problem };
    } finally {
      try {
        history.record(usage.snapshot());
      } catch (error) {
        core.logger.warn("Usage history was not saved:", error);
      }
    }
  }

  // One answer at a time, like in a chat of the bot. A cancelled one frees the queue at once: the request on its way
  // cannot be recalled (and may be billed), but nothing more is asked and its answer is not kept.
  function perform(paidWork, fallback) {
    const task = { cancelled: false, window: asking.getStore() };
    const cancelled = new Promise((resolve, reject) => {
      task.cancel = () => {
        task.cancelled = true;
        tasks.delete(task);
        task.onCancel?.();
        reject(new AppError("CANCELLED", "Ответ отменён."));
      };
    });
    const job = queue.then(() => {
      if (task.cancelled) return cancelled;

      const work = running.run(task, () => answer(paidWork, fallback));

      work.catch(() => {});
      return Promise.race([work, cancelled]);
    }).finally(() => tasks.delete(task));

    cancelled.catch(() => {});
    queue = job.catch(() => {});
    tasks.add(task);
    // One that still waits in the queue is cancelled at once, not when its turn comes.
    return Promise.race([job, cancelled]);
  }

  const cancelAll = () => tasks.forEach((task) => task.cancel());

  const ask = (build, fallback) => perform(() => talk(build), fallback);

  // ---------------------------------------------------------------- pictures, speech, a piece of text

  function askAboutPicture({ image, text: question }) {
    const values = settings.get();
    const id = values.imageModel || values.model;
    const model = models.find(id);

    // Known before the request, so nobody pays for a refusal.
    if (model && !model.images) throw new AppError("NO_IMAGES", `${model.name} не видит картинки. Выбери в настройках модель для картинок.`);

    return perform(async () => {
      requireKey();
      return { text: await core.openrouter.askAIWithImage(ME, question || ABOUT_PICTURE, { dataUrl: image }, person()), ideas: [] };
    });
  }

  const transcribe = ({ audio }) => perform(async () => {
    requireKey();
    return { text: await core.openrouter.transcribeAudio(audio, "wav") };
  });

  // Asked beside the talk: the text may be anything the person has copied, and it stays out of the memory.
  const workOnText = ({ kind, text: content }) => perform(async () => {
    requireKey();
    // The answer is as long as the text itself, and a long one takes its time.
    const reply = await core.openrouter.requestToolCompletion(textRequest(kind, content), { temperature: 0.3, maxTokens: Math.max(config.OPENROUTER_MAX_TOKENS, content.length), timeout: LONG_TEXT_MS });

    if (!reply.text.trim()) throw Object.assign(new Error("EMPTY"), { code: "EMPTY_REPLY" });
    return { text: reply.text.trim(), ideas: [], cut: reply.finishReason === "length" };
  });

  // ---------------------------------------------------------------- sparks

  const frameOf = () => tastes.get(ME, ME).frame;
  const frameLine = (mode) => core.profile.frameForModel(modes.modeFrame(frameOf(), mode));

  function decode(code) {
    const decoded = core.sparkCode.decodeSpark(code);

    if (!decoded.ok) {
      throw new AppError("BAD_CODE", decoded.error === "spark_code_outdated"
        ? "Этот код от прежней версии: такой искры больше нет."
        : "Код искры не подошёл: проверь, что он скопирован целиком.");
    }

    return decoded;
  }

  function sparkView({ spark, technique }, { mode = modes.DEFAULT_MODE, chaos = mode.chaos } = {}) {
    const code = core.sparkCode.encodeSpark(spark, technique);

    return {
      code,
      mode: mode.id,
      chaos,
      title: mode.id === modes.DEFAULT_MODE.id ? "Искра" : mode.label,
      ingredients: Object.entries(spark).map(([name, value]) => ({ name, label: engine.labelOf(name), value, reroll: name !== "domain" })),
      canAddAudience: !Object.hasOwn(spark, "audience"),
      technique: { name: technique.name, how: technique.how },
      text: cards.renderSparkCard(spark, technique, { mode, chaos })
    };
  }

  function learn(kind, spark, ingredient) {
    try {
      return tastes.signal(ME, ME, kind, spark, ingredient).ok;
    } catch (error) {
      core.logger.error("Spark profile failed:", error);
      return false;
    }
  }

  function drawSpark({ mode: modeId, chaos, shape, from, reroll }) {
    const mode = modes.modeById(modeId) || modes.DEFAULT_MODE;
    const profile = modes.profileFor(mode, chaos);
    const { pools, weights, candidates, favor } = tastes.tune(ME, ME, profile);

    if (reroll) {
      const shown = decode(from);

      // The card on the screen may be older than the last spark: it becomes the last one, then one part of it changes.
      core.history.record(ME, [shown.spark], shown.technique);
      if (Object.hasOwn(shown.spark, reroll)) learn("reroll", shown.spark, reroll);
    }

    const drawn = core.history.draw(ME, core.rng, { shape, reroll: reroll ? [reroll] : undefined, pools, weights, candidates, favor });

    if (!drawn.ok) throw new AppError("NO_SPARK", "Искра не загорелась. Попробуй ещё раз.");
    return sparkView({ spark: drawn.sparks[0], technique: drawn.technique }, { mode, chaos: profile.chaos });
  }

  function sparkIdeas({ code, topic = "", mode: modeId, deep }) {
    const { spark, technique } = decode(code);
    const chosen = modes.modeById(modeId) || modes.DEFAULT_MODE;
    const mode = chosen.ai ? chosen : modes.DEFAULT_MODE;

    return ask(() => {
      core.history.record(ME, [spark], technique);
      return requests.sparkRequest(topic, spark, technique, deep ? modes.modeById("deep") : mode, frameLine(mode));
    }, () => cards.localSketch(spark, technique, { frame: frameOf(), mode, topic }));
  }

  function ideasByTopic({ topic: about, kind }) {
    return ask(() => [`${kind === "idea" ? "Придумай идеи" : "Устрой мозговой штурм"} по теме: ${about}`, frameLine()].filter(Boolean).join("\n"), () => {
      const { spark, technique } = decode(drawSpark({}).code);

      return cards.localSketch(spark, technique, { frame: frameOf(), topic: about });
    });
  }

  const votes = new Set();

  // ---------------------------------------------------------------- bank

  function ideaOf(id) {
    const code = bank.normalizeId(id);
    const idea = code && bank.getFor(store, ME, ME, code);

    if (!idea) throw new AppError("NOT_FOUND", "Идеи с таким кодом нет.");
    return idea;
  }

  const REFUSALS = {
    too_many_ideas: `В банке уже максимум идей (${bank.IDEA_LIMITS.perScope}). Удали ненужные.`,
    title_taken: "Такое название уже есть у другой идеи.",
    version_not_found: "Такой версии нет.",
    not_found: "Идеи с таким кодом нет."
  };

  function settle(result) {
    if (!result.ok) throw new AppError(String(result.error || "REFUSED").toUpperCase(), REFUSALS[result.error] || "Не получилось сохранить.");
    return result;
  }

  function assertNoSecret(...parts) {
    if (core.looksCredential(parts.flat().filter(Boolean).join(" "))) {
      throw new AppError("SECRET", "Похоже на пароль или ключ: такое я не сохраняю.");
    }
  }

  // `shown`: the idea comes from an answer about a spark. Only then it says something about the person's taste.
  function saveIdea({ force, shown: fromSpark, ...shown }) {
    const idea = core.present.toBankIdea(shown);

    if (!idea) assertNoSecret(shown.title, shown.pitch, shown.first_step, shown.tags);
    if (!idea) throw new AppError("SECRET", "Похоже на пароль или ключ: такое я не сохраняю.");

    const scope = bank.scopeKey(ME, ME);
    const result = store.change((data) => {
      const similar = force ? null : bank.findSimilar(data, scope, idea);

      return similar ? { ok: false, error: "similar_idea", similar } : bank.addIdea(data, scope, idea, Date.now());
    });

    // A question for the person, not a failure.
    if (result.error === "similar_idea") return { similar: result.similar };

    settle(result);
    const last = fromSpark ? core.history.recent(ME).last : null;

    if (last) learn("save", last);
    return { id: result.id, title: result.idea.title, updated: Boolean(result.updated) };
  }

  function workOnIdea({ kind, id, second, part }) {
    const canSave = () => requests.ideaToolsReady(ME);

    ideaOf(id);

    if (kind === "combine") {
      if (!second || bank.normalizeId(second) === bank.normalizeId(id)) throw new AppError("NEED_TWO", "Для скрещивания нужны две разные идеи.");
      ideaOf(second);
      return ask(() => requests.combineRequest(ideaOf(id), ideaOf(second), { canSave: canSave() }));
    }

    if (kind === "evolve") return ask(() => requests.evolveRequest(ideaOf(id), { canSave: canSave() }));

    return ask(() => requests.projectRequest(ideaOf(id), part, frameLine()), () => core.local.localProject(ideaOf(id), part, frameOf()));
  }

  const lab = createLab({ core, me: ME, text, running, requireKey, perform, ideaOf, decode, saveToBank: saveIdea });

  core.lifecycle.registerModule("lab", lab.hooks);

  // ---------------------------------------------------------------- reminders and the daily spark

  const REMINDER_REFUSALS = {
    time_is_in_the_past_or_too_soon: "Это время уже прошло или наступит через несколько секунд.",
    too_far_ahead: "Напоминание можно поставить не дальше чем на год.",
    too_many_reminders: "Больше напоминаний не поместится: удали ненужные."
  };

  function addReminder({ text: about, minutes, at, idea }) {
    assertNoSecret(about);

    // The idea may have been deleted since the notification: then it is a plain reminder.
    const ideaId = idea && bank.getFor(store, ME, ME, idea) ? idea : null;
    const result = store.change((data) => core.reminders.scheduleReminder(data,
      { chatId: ME, userId: ME, name: settings.get().name, isGroup: false, now: Date.now }, { text: about, in_minutes: minutes, at, ideaId }));

    if (!result.ok) throw new AppError("REMINDER_REFUSED", REMINDER_REFUSALS[result.error] || "Не получилось поставить напоминание.");
    return { id: result.id, at: Date.parse(result.dueAtUtc) };
  }

  // A reminder that waits on the screen moves; one that Windows has shown is gone from the file and is set anew.
  function snoozeReminder({ id: wanted, minutes, ...rest }) {
    const moved = wanted ? core.reminders.postponeReminder(store, ME, wanted, Date.now() + minutes * 60 * 1000) : { ok: false };

    return moved.ok ? { id: moved.id, at: moved.dueAt } : addReminder({ ...rest, minutes });
  }

  function describeReminders() {
    const titles = new Map(bank.listFor(store, ME, ME, { limit: bank.IDEA_LIMITS.perScope }).ideas.map(({ id: code, title }) => [code, title]));
    const every = core.reminders.dailyOf(store, ME);

    return {
      list: core.reminders.listReminders(store, ME, ME).map(({ id: code, dueAt, text: about, ideaId }) => ({ id: code, at: dueAt, text: about, idea: ideaId ? { id: ideaId, title: titles.get(ideaId) || "" } : null })),
      daily: every ? { time: every.time, next: every.nextAt } : null
    };
  }

  // ---------------------------------------------------------------- files

  const IMPORT_REFUSALS = {
    not_json: "Это не файл выгрузки: он не читается как JSON.",
    not_an_export: "В этом файле нет данных бота или приложения.",
    unknown_version: "Файл сделан более новой версией. Обнови приложение.",
    file_too_large: "Файл слишком большой для выгрузки."
  };

  // What the main process writes to a file or has read from one. The window never sees a path.
  const transfer = {
    async data() {
      const { data, failed } = await core.lifecycle.exportData({ userId: ME });

      // One damaged part must not keep the rest from being saved: the window says which one is missing.
      if (failed.length && !Object.keys(data).length) throw new AppError("EXPORT_FAILED", "Данные не прочитались, файл не создан. Попробуй ещё раз.");

      return {
        unavailable: failed,
        name: `my-data-${cards.dateStamp()}.json`,
        content: core.redact(JSON.stringify({ version: core.transfer.VERSION, exportedAt: new Date().toISOString(), userId: ME, ...data, ...(failed.length ? { unavailable: failed } : {}) }, null, 2))
      };
    },
    bank() {
      const { ideas } = bank.listFor(store, ME, ME, { limit: bank.IDEA_LIMITS.perScope });

      if (!ideas.length) throw new AppError("EMPTY", "В банке пока нет идей.");
      return { name: `ideas-${cards.dateStamp()}.md`, content: core.redact(cards.renderIdeasMarkdown(ideas, cards.dateStamp())) };
    },
    tool: ({ id: wanted }) => lab.file(wanted),
    // `apply: false` counts on a copy of the data and changes nothing.
    import(content, { apply = false } = {}) {
      const parsed = core.transfer.parseExport(content);

      if (!parsed.ok) throw new AppError("BAD_FILE", IMPORT_REFUSALS[parsed.error]);

      const { file: found } = parsed;
      const who = { chatId: ME, userId: ME, name: settings.get().name };
      const merge = (data) => core.transfer.mergeExport(data, who, found, Date.now());
      const report = apply ? store.change(merge) : merge(store.view((data) => data));
      const profile = found.profiles.find(({ frame, taste }) => Object.keys(frame || {}).length || taste?.signals);
      const own = tastes.get(ME, ME);

      report.frame = Boolean(profile) && !Object.keys(own.frame).length && Object.keys(profile.frame || {}).length > 0;
      report.taste = Boolean(profile) && !own.taste.signals && Boolean(profile.taste?.signals);
      report.daily = typeof found.daily?.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(found.daily.time) && !core.reminders.dailyOf(store, ME) ? found.daily.time : null;

      report.lab = { added: 0, known: 0, noRoom: 0, skipped: 0 };
      try {
        if (found.lab) report.lab = lab.importData(found.lab, { apply });
      } catch (error) {
        // The file of this laboratory is damaged: the rest of the import has nothing to do with it.
        core.logger.warn("The laboratory was not imported:", error);
        report.lab.failed = true;
      }
      if (apply && (report.frame || report.taste)) tastes.restore(ME, ME, profile);
      if (apply && report.daily) core.reminders.setDaily(store, { chatId: ME, userId: ME, time: report.daily, timeZone: config.BOT_TIMEZONE }, Date.now());
      return report;
    }
  };

  // ---------------------------------------------------------------- talk

  // The requests the application writes for the person ("🎲 Искра для идеи…") are part of the talk, but the window shows
  // them as a short line: their first one.
  const REQUEST_HEADS = [
    "🎲 Искра для идеи.", "🏆 Челлендж дня.", "🧬 Эволюция идеи.", "🧪 Комбинация идей.", "🔤 Идея по слову",
    ...modes.SPARK_MODES.map(({ emoji, label }) => `${emoji} ${label}.`),
    ...Object.values(core.local.PROJECT_KINDS).map(({ heading }) => `${heading}.`)
  ];

  // A person may begin a message with the same words; the application adds the frame on the second line.
  const TOPIC_HEADS = ["Придумай идеи по теме: ", "Устрой мозговой штурм по теме: "];
  const isRequest = (content) => REQUEST_HEADS.some((head) => content.startsWith(head)) ||
    (TOPIC_HEADS.some((head) => content.startsWith(head)) && /^[^\n]*\nРамки человека \(/.test(content));

  const PICTURE_HEAD = "[Image attached]";

  function describeMessage({ role, content }) {
    if (role === "user" && content.startsWith(PICTURE_HEAD)) {
      const question = content.slice(PICTURE_HEAD.length).replace(/^\nCaption\/request: /, "");

      return { role, request: true, text: ["Картинка", question === ABOUT_PICTURE ? "" : question].filter(Boolean).join(" · ") };
    }
    if (role !== "user" || !isRequest(content)) return { role, text: content };

    const lines = content.split("\n");
    const detail = lines.find((line) => /^(?:Тема|Слово|Область|Идея)[ :]/.test(line));

    return { role, request: true, text: [lines[0], detail].filter(Boolean).map((line) => line.replace(/\.$/, "")).join(" · ") };
  }

  function sendMessage({ text: message }) {
    const command = parseCommand(message);

    if (!command) return ask(() => message);
    if (command.open || command.text) return command;

    switch (command.action) {
      case "idea":
      case "brainstorm": return ideasByTopic({ topic: command.topic, kind: command.action });
      case "challenge": return ask(() => requests.challengeRequest(cards.drawChallenge(), command.idea));
      case "word": return ask(() => core.word.wordRequest(command.platform, command.word));
      case "persona": return setPersona(command);
      default: return workOnIdea(command);
    }
  }

  function setPersona({ persona }) {
    core.memory.setPersona(ME, persona);
    return { text: `Характер: ${core.persona.personaLabel(persona)}.`, ideas: [], persona };
  }

  // ---------------------------------------------------------------- settings

  function describeSettings() {
    const values = settings.get();
    const model = models.find(values.model);

    return { settings: values, key: keys.describe(), model: model || { id: values.model }, timeZone: config.BOT_TIMEZONE || "UTC", version, dataDir };
  }

  // The catalogue has no number of its own: its size is what changes from version to version.
  const catalogSize = Object.values(core.sparkCode.LIVE_POOLS).reduce((sum, values) => sum + values.length, 0);
  const none = {};
  const code = { type: "string", max: 80, required: true };
  const id = { type: "string", max: 20, required: true };
  const modeRule = { type: "enum", values: modes.MODE_IDS };
  const topic = { type: "string", min: 0, max: 500 };
  const ideaFields = {
    title: { type: "string", min: 2, max: 120 },
    pitch: { type: "string", lines: true, min: 5, max: 1000 },
    tags: { type: "list", maxItems: bank.IDEA_LIMITS.tags, item: { type: "string", min: 1, max: bank.IDEA_LIMITS.tagChars } }
  };
  const frameRule = (name) => ({ type: "enum", values: ["", ...Object.keys(core.profile.FRAMES[name].options)] });

  const actions = {
    ...lab.actions,
    "app.state": { spec: none, run: () => ({
      ...describeSettings(),
      about: { version, core: coreVersion, values: catalogSize, techniques: core.catalog.TECHNIQUES.length },
      persona: core.persona.resolvePersona(core.memory.getUserMemory(ME)),
      personas: core.persona.PERSONAS.map((name) => ({ id: name, label: core.persona.personaLabel(name) })),
      modes: modes.SPARK_MODES.map(({ id: name, emoji, label, description, chaos, ai }) => ({ id: name, emoji, label, description, chaos, ai })),
      chaosLevels: modes.CHAOS_LEVELS,
      platforms: Object.entries(core.word.PLATFORMS).map(([name, { name: label }]) => ({ id: name, label })),
      statuses: bank.IDEA_STATUSES,
      textWorks: Object.entries(TEXT_WORKS).map(([name, { label }]) => ({ id: name, label })),
      limits: { text: MAX_TEXT, ideas: bank.IDEA_LIMITS }
    }) },

    "chat.history": { spec: none, run: () => core.memory.getUserMemory(ME).messages.filter(({ role }) => role !== "system").map(describeMessage) },
    "chat.send": { spec: { text: { ...text(), required: true } }, run: sendMessage },
    "chat.picture": { spec: { image: { ...picture, required: true }, text: text() }, run: askAboutPicture },
    "chat.transcribe": { spec: { audio: { ...recording, required: true } }, run: transcribe },
    "text.work": { spec: { kind: { type: "enum", values: Object.keys(TEXT_WORKS), required: true }, text: { ...text(), required: true } }, run: workOnText },
    "chat.cancel": { spec: none, run: () => {
      const own = [...tasks].filter((task) => task.window === asking.getStore());

      own.forEach((task) => task.cancel());
      return { cancelled: own.length > 0 };
    } },
    "chat.persona": { spec: { persona: { type: "enum", values: core.persona.PERSONAS, required: true } }, run: setPersona },
    // Like /reset of the bot: the talk, saved facts and the taste. Ideas, frames and reminders stay.
    "chat.reset": { spec: none, run: async () => {
      cancelAll();
      const { failed } = await core.lifecycle.forgetChat(ME);

      try {
        // The spare copies beside the files still hold what was forgotten.
        core.memory.scrubBackup();
        store.change(() => ({ ok: true }));
      } catch (error) {
        core.logger.warn("The spare copies were not cleaned:", error);
        failed.push("backups");
      }

      if (failed.length) throw new AppError("RESET_FAILED", "Память очищена не полностью. Попробуй ещё раз.");
      return {};
    } },

    "spark.draw": {
      spec: {
        mode: modeRule,
        chaos: { type: "int", min: 0, max: modes.MAX_CHAOS },
        shape: { type: "enum", values: ["minimal", "maximal"] },
        from: { ...code, required: false },
        reroll: { type: "enum", values: engine.INGREDIENTS.filter((name) => name !== "domain") }
      },
      run(args) {
        if (Boolean(args.reroll) !== Boolean(args.from)) throw new AppError("BAD_ARGUMENTS", "Не хватает кода искры.");
        return drawSpark(args);
      }
    },
    "spark.open": { spec: { code }, run: ({ code: typed }) => {
      const decoded = decode(typed);

      core.history.record(ME, [decoded.spark], decoded.technique);
      return sparkView(decoded);
    } },
    "spark.ideas": { spec: { code, topic, mode: modeRule, deep: { type: "bool", default: false } }, run: sparkIdeas },
    "spark.sketch": { spec: { code, topic, mode: modeRule }, run({ code: shown, topic: about, mode }) {
      const { spark, technique } = decode(shown);

      return { text: cards.localSketch(spark, technique, { frame: frameOf(), mode: modes.modeById(mode), topic: about }), ideas: [], local: true };
    } },
    "spark.rate": { spec: { code, rate: { type: "enum", values: ["like", "dislike"], required: true } }, run({ code: shown, rate }) {
      if (votes.has(shown)) return { counted: false };

      const { spark } = decode(shown);

      if (!learn(rate, spark)) throw new AppError("NOT_LEARNED", "Не получилось запомнить.");
      votes.add(shown);
      return { counted: true };
    } },
    "challenge.today": { spec: none, run: () => {
      const at = Date.now();
      const { spark, technique, task } = cards.drawChallenge(at);

      return { task, card: sparkView({ spark, technique }), at };
    } },
    // `at` is the moment of the card on the screen: after midnight the answer is still about that card.
    "challenge.answer": {
      spec: { text: { ...text(2000), required: true }, at: { type: "int", min: 0, max: 8e15, required: true } },
      run: ({ text: idea, at }) => ask(() => requests.challengeRequest(cards.drawChallenge(at), idea))
    },

    "ideas.topic": {
      spec: { topic: { type: "string", min: 2, max: 500, required: true }, kind: { type: "enum", values: ["idea", "brainstorm"], default: "idea" } },
      run: ideasByTopic
    },
    "ideas.word": {
      spec: { platform: { type: "enum", values: Object.keys(core.word.PLATFORMS), default: "windows" }, word: { type: "string", min: 1, max: core.word.MAX_WORD_CHARS, required: true } },
      run: ({ platform, word }) => ask(() => core.word.wordRequest(platform, word))
    },

    "bank.list": {
      spec: { query: { type: "string", min: 0, max: 200 }, status: { type: "enum", values: ["", ...bank.IDEA_STATUSES] } },
      run: ({ query, status }) => ({
        ...bank.listFor(store, ME, ME, { query, status: status || undefined, limit: bank.IDEA_LIMITS.perScope }),
        ...bank.countsFor(store, ME, ME)
      })
    },
    "bank.get": { spec: { id }, run({ id: wanted }) {
      const idea = ideaOf(wanted);

      return {
        idea,
        versions: bank.historyFor(store, ME, ME, idea.id).versions,
        reminder: core.reminders.ideaReminders(store, ME, ME)[idea.id] || null
      };
    } },
    "bank.save": {
      spec: {
        ...ideaFields,
        title: { ...ideaFields.title, required: true },
        pitch: { ...ideaFields.pitch, required: true },
        first_step: { type: "string", min: 0, max: 300 },
        shown: { type: "bool", default: false },
        force: { type: "bool", default: false }
      },
      run: saveIdea
    },
    "bank.update": {
      spec: {
        id,
        title: { type: "string", min: 2, max: bank.IDEA_LIMITS.titleChars },
        pitch: { type: "string", lines: true, min: 5, max: bank.IDEA_LIMITS.pitchChars },
        next_step: { type: "string", min: 0, max: bank.IDEA_LIMITS.nextChars },
        tags: ideaFields.tags,
        status: { type: "enum", values: bank.IDEA_STATUSES }
      },
      run({ id: wanted, ...changes }) {
        const idea = ideaOf(wanted);

        assertNoSecret(changes.title, changes.pitch, changes.next_step, changes.tags);
        if (changes.tags) changes.tags = bank.cleanTags(changes.tags);
        return { idea: settle(store.change((data) => bank.updateIdea(data, bank.scopeKey(ME, ME), idea.id, changes, false, Date.now()))).idea };
      }
    },
    "bank.remove": { spec: { id }, run: ({ id: wanted }) => {
      const removed = settle(bank.removeIdeaFor(store, ME, ME, ideaOf(wanted).id));

      return { remindersCancelled: removed.reminders_cancelled || 0 };
    } },
    "bank.revert": { spec: { id, rev: { type: "int", min: 1, max: 1e6, required: true } }, run: ({ id: wanted, rev }) => ({
      idea: settle(bank.revertFor(store, ME, ME, ideaOf(wanted).id, rev)).idea
    }) },
    "bank.work": {
      spec: {
        kind: { type: "enum", values: ["evolve", "combine", "project"], required: true },
        id,
        second: { ...id, required: false },
        part: { type: "enum", values: Object.keys(core.local.PROJECT_KINDS), default: "project" }
      },
      run: workOnIdea
    },

    "reminders.list": { spec: none, run: describeReminders },
    "reminders.add": {
      spec: { text: { type: "string", min: 1, max: 200, required: true }, minutes: { type: "int", min: 1, max: 525600 }, at: { type: "string", max: 40 }, idea: { ...id, required: false } },
      run: addReminder
    },
    "reminders.snooze": {
      spec: { id: { ...id, required: false }, text: { type: "string", min: 1, max: 200, required: true }, minutes: { type: "int", min: 1, max: 1440, required: true }, idea: { ...id, required: false } },
      run: snoozeReminder
    },
    "reminders.cancel": { spec: { id }, run: ({ id: wanted }) => ({ cancelled: core.reminders.cancelReminders(store, ME, ME, wanted) }) },
    // The daily spark: "HH:MM", or empty to switch it off.
    "daily.set": {
      spec: { time: { type: "custom", required: true, parse: (raw) => (raw === "" || /^([01]\d|2[0-3]):[0-5]\d$/.test(raw) ? { ok: true, value: raw } : { ok: false, error: "time must be HH:MM" }) } },
      run({ time }) {
        if (time) core.reminders.setDaily(store, { chatId: ME, userId: ME, time, timeZone: config.BOT_TIMEZONE }, Date.now());
        else core.reminders.cancelDaily(store, ME);
        return describeReminders();
      }
    },

    "profile.get": { spec: none, run: describeProfile },
    "profile.frame": {
      spec: { time: frameRule("time"), budget: frameRule("budget"), platform: frameRule("platform"), format: frameRule("format"), skills: { type: "string", min: 0, max: 200 } },
      run(frame) {
        assertNoSecret(frame.skills);
        settle(tastes.setFrame(ME, ME, frame));
        return describeProfile();
      }
    },
    "profile.forgetTaste": { spec: none, run: () => {
      settle(tastes.resetTaste(ME, ME));
      return describeProfile();
    } },

    "settings.get": { spec: none, run: describeSettings },
    "settings.update": { spec: SETTINGS_SPEC, run: (patch) => {
      if (patch.name) assertNoSecret(patch.name);
      settings.update(patch);
      applyConfig();
      if (patch.name !== undefined) core.memory.renamePerson(ME, patch.name);
      return describeSettings();
    } },
    "key.set": { spec: { key: { type: "string", min: 10, max: 300, required: true } }, run: async ({ key }) => {
      const problem = config.openRouterKeyProblem(key);

      // A password or a key of another service must not leave this computer.
      if (problem || !key.startsWith("sk-or-")) throw new AppError("BAD_KEY", "Это не похоже на ключ OpenRouter: он начинается с sk-or-.");

      // Checked before it is stored: a mistyped key must not replace a working one.
      const account = await models.checkKey(key);

      await keys.set(key);
      applyConfig();
      return { ...describeSettings(), account };
    } },
    "key.clear": { spec: none, run: () => {
      keys.clear();
      applyConfig();
      return describeSettings();
    } },
    "key.check": { spec: none, run: async () => {
      if (!keys.value()) throw new AppError("NO_KEY", "Ключ не задан.");
      return models.checkKey();
    } },
    "models.list": { spec: { kind: { type: "enum", values: ["text", "speech"], default: "text" }, refresh: { type: "bool", default: false } }, run: (args) => models.list(args) },
    "usage.get": { spec: none, run: () => {
      const { day, requests: count, totalTokens, cost, byModel } = usage.snapshot();

      return { today: { day, requests: count, tokens: totalTokens, cost, byModel }, history: history.list() };
    } }
  };

  function describeProfile() {
    const { frame, taste } = tastes.get(ME, ME);

    return {
      frame,
      taste: core.profile.describeTaste(taste),
      options: Object.entries(core.profile.FRAMES).map(([name, { label, options }]) => ({
        name, label, values: Object.entries(options).map(([value, option]) => ({ value, label: option.label }))
      })),
      presets: Object.values(core.profile.PRESETS)
    };
  }

  return {
    actions,
    // Runs an action for a window; `who` tells one from another.
    asWindow: (who, work) => asking.run(who, work),
    files: transfer,
    // Delivers what is due now; the scheduler does the same by its timer.
    tick: reminders.tick,
    // A reminder Windows took and then did not show: from now on it is only on the screen.
    keepReminder: ({ id: code, text: about, idea }) => core.reminders.keepShownReminder(store, { id: code, chatId: ME, userId: ME, name: settings.get().name, text: about, ideaId: idea }, Date.now()),
    // Everything on disk, files released: called once, when the application quits.
    close() {
      cancelAll();
      lab.close();
      reminders.stop();
      writer.flush();
      core.memory.closeMemory();
    }
  };
}

module.exports = { createApp };
