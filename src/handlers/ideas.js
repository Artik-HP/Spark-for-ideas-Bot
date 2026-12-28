const CONFIG = require("../config");
const logger = require("../utils/logger");
const { splitMessage } = require("../utils/text");
const { trySendMessage } = require("../utils/safe");
const { redact } = require("../utils/redact");
const { ideaReminders } = require("../companion/reminders");
const { systemRng } = require("../companion/rules");
const { getStore } = require("../companion/store");
const { TECHNIQUES } = require("../ideas/catalog");
const bank = require("../ideas/bank");
const {
  SHOWN_IDEAS, BRAINSTORM_HINT, EMPTY_BANK, parseIdeasArgument, renderIdeasMarkdown, dateStamp, renderTechniques,
  SPARK_FAILED, renderSparkCard, sparkCodeOf, sameSpark, parseSparkArgument, SPARK_CODE_REFUSALS,
  renderDailyCard, localSketch, renderModes, drawChallenge, renderChallenge, renderHistory, renderIdeas,
  renderFrame, renderTaste
} = require("../ideas/cards");
const { BANK_ENABLED, IDEA_BUTTONS, IDEA_COMMANDS } = require("../ideas/commands");
const { bankStatusLine, renderIdeaCard } = require("../ideas/render");
const { sparkHistory } = require("../ideas/recent");
const { INGREDIENTS, labelOf, techniqueById } = require("../ideas/spark");
const { decodeSpark } = require("../ideas/code");
const { DEFAULT_MODE, modeById, modeFrame, profileFor } = require("../ideas/modes");
const { toBankIdea } = require("../ideas/present");
const { PRESETS, createProfiles, frameForModel, parseFrame } = require("../ideas/profile");
const { looksCredential } = require("../companion/secrets");
const { localProject } = require("../ideas/local");
const {
  ideaToolsReady, sparkRequest, challengeRequest, parseProjectArgument, projectRequest, evolveRequest,
  combineRequest
} = require("../ideas/requests");
const { ASK_PLATFORM, PLATFORMS, askWord, cleanWord, parseWordArgument, wordRequest, wordWaits } = require("../ideas/word");
const { actions, callbackMessage, clearKeyboard } = require("./actions");
const { withMessageAuth } = require("../services/auth");
const { claimIncomingMessage, enqueueChatTask } = require("../services/telegram");
const { messageAuthorized } = require("./guard");
const { answerWithAi } = require("./reply");

// Commands and keyboard buttons of the idea generator (their list is in src/ideas/commands.js). Most of them are a
// request to the model written by the bot (answerWithAi); /ideas and /techniques are answered by code alone, so
// they are instant and cost nothing.

// Registered in src/bot.js (src/lifecycle.js) when the bank is on. /reset does not touch ideas: they are made by the person.
const lifecycleHooks = {
  statusLines: ({ chatId, userId }) => bankStatusLine(bank.countsFor(getStore(), chatId, userId)),
  exportData: ({ userId }) => bank.exportFor(getStore(), userId)
};

function kindForButton(text) {
  return Object.entries(IDEA_BUTTONS).find(([, label]) => label === text)?.[0] || null;
}

function argumentOf(text) {
  return String(text || "").replace(/^\/\w+(?:@\w+)?/, "").trim();
}

// Buttons under the card: "🔁" redraws one ingredient (not the area: it is the anchor), "➕ Для кого" adds the audience,
// "🌿 Проще" and "🎯 Конкретнее" draw a spark of two or four ingredients. The code redraws, not the model, so they work
// with any character. Each button remembers the card's spark and topic.
function sparkRows(spark, topic, { mode = DEFAULT_MODE.id, chaos, profile = BANK_ENABLED } = {}) {
  const card = { spark, topic, ...(mode !== DEFAULT_MODE.id ? { mode } : {}), ...(chaos !== undefined ? { chaos } : {}) };
  const swaps = INGREDIENTS.filter((name) => name !== "domain" && Object.hasOwn(spark, name))
    .map((name) => ({ text: `🔁 ${labelOf(name)}`, data: { ...card, reroll: name } }));

  if (!Object.hasOwn(spark, "audience")) {
    swaps.push({ text: `➕ ${labelOf("audience")}`, data: { ...card, reroll: "audience" } });
  }

  const rows = [];

  for (let index = 0; index < swaps.length; index += 2) {
    rows.push(swaps.slice(index, index + 2));
  }

  rows.push([{ text: "🌿 Проще", data: { ...card, shape: "minimal" } }, { text: "🎯 Конкретнее", data: { ...card, shape: "maximal" } }]);
  // The same spark again, in depth (one idea with logic, pros, limits), or as a sketch without the model.
  rows.push([{ text: "🧠 Глубже", data: { ...card, view: "deep" } }, { text: "📦 Без AI", data: { ...card, view: "local" } }]);

  // One vote per card: both buttons share the mark.
  if (profile) {
    const vote = { done: false };

    rows.push([
      { text: "👍", data: { ...card, rate: "like", vote } },
      { text: "👎", data: { ...card, rate: "dislike", vote } },
      { text: "🧩 Рамки", data: { ...card, view: "frame" } }
    ]);
  }

  return rows;
}

// "/start spark_<код>" (the website's "Развить в Telegram") → the code, or null for a /start without it.
function startSparkCode(text) {
  return String(text || "").match(/^\/start(?:@\w+)?\s+spark_(\S+)\s*$/)?.[1] || null;
}

// What can be done with a forgotten idea right under the daily spark. Everything but "Развить" works without the model.
const REVISIT_STATUSES = {
  parked: { button: "💤 Отложить", done: "💤 Отложил" },
  done: { button: "✅ Уже сделана", done: "✅ Отметил как готовую" }
};

function revisitRow({ id }) {
  return [
    { text: "🧬 Развить", data: { revisit: id } },
    ...Object.entries(REVISIT_STATUSES).map(([status, { button }]) => ({ text: button, data: { revisit: id, status } }))
  ];
}

const RESET_WORDS = ["сброс", "сбросить", "reset", "clear"];

// `history` is shared with the model's idea_spark, so a spark shown on the card can later be changed in the talk.
// The platform buttons of "🔤 Идея по слову": a word already typed after /word rides on them.
function platformRows(word = "") {
  return [Object.entries(PLATFORMS).map(([platform, { label }]) => ({ text: label, data: { platform, word } }))];
}

function createIdeaCommands({ bot, keyboard, rng = systemRng, store = getStore, history = sparkHistory, waits = wordWaits }) {
  const tastes = createProfiles({ store });

  // The person's frame; empty when there is none or it cannot be read: the answer comes without it.
  function frameOf(msg) {
    if (!BANK_ENABLED) return {};

    try {
      return tastes.get(msg.chat.id, msg.from?.id ?? msg.chat.id).frame;
    } catch (error) {
      logger.error("Spark profile failed:", error);
      return {};
    }
  }

  // The same as a line for the model, or null.
  const frameLine = (msg, mode) => frameForModel(modeFrame(frameOf(msg), mode));

  // A vote is a side effect of a press: when it cannot be written down, the press itself still works.
  function learn(query, kind, spark, ingredient) {
    if (!BANK_ENABLED || !spark) return false;

    try {
      return tastes.signal(query.message.chat.id, query.from.id, kind, spark, ingredient).ok;
    } catch (error) {
      logger.error("Spark profile failed:", error);
      return false;
    }
  }

  async function sendButtons(chatId, userId, kind, text, rows) {
    const buttons = actions.create({ chatId, userId, kind, rows });
    const sent = await trySendMessage(bot, chatId, text, { reply_markup: buttons.markup });

    if (sent) {
      buttons.attach(sent.message_id);
      clearKeyboard(bot, chatId, buttons.previousMessageId);
    }
  }

  function showFrame(chatId, userId) {
    const { frame } = tastes.get(chatId, userId);
    const presets = Object.entries(PRESETS).map(([preset, { label }]) => ({ text: label, data: { preset } }));

    return sendButtons(chatId, userId, "profile", renderFrame(frame), [
      presets.slice(0, 2),
      presets.slice(2),
      ...(Object.keys(frame).length ? [[{ text: "Убрать рамки", data: { clear: "frame" } }]] : [])
    ]);
  }

  function showTaste(chatId, userId) {
    const { taste } = tastes.get(chatId, userId);

    return taste.signals
      ? sendButtons(chatId, userId, "profile", renderTaste(taste), [[{ text: "Забыть вкус", data: { clear: "taste" } }]])
      : send(chatId, renderTaste(taste));
  }

  // "💾 2" under presented ideas: straight into the bank, no model. A lookalike of a saved idea is a question first;
  // `force` is the answer "save it anyway".
  async function saveShown(query, shown, { force = false } = {}) {
    const chatId = query.message.chat.id;
    const userId = query.from.id;
    const idea = toBankIdea(shown);

    if (!idea) {
      return send(chatId, "Похоже на пароль или ключ: такое я не сохраняю.");
    }

    try {
      const scope = bank.scopeKey(chatId, userId);
      const result = store().change((data) => {
        const similar = force ? null : bank.findSimilar(data, scope, idea);

        return similar ? { ok: false, error: "similar_idea", similar } : bank.addIdea(data, scope, idea, Date.now());
      });

      if (result.ok) {
        learn(query, "save", history.recent(chatId).last);
        return await send(chatId, `💾 ${result.updated ? "Обновил в банке" : "В банке"}: «${idea.title}», код ${result.id}.\nОткрыть: /ideas show ${result.id}, улучшить: /evolve ${result.id}`);
      }

      if (result.error !== "similar_idea") {
        return await send(chatId, result.error === "too_many_ideas"
          ? "В банке уже максимум идей. Удали ненужные: /ideas del код."
          : "Не получилось сохранить: хранилище заполнено.");
      }

      const { id, title, exact } = result.similar;

      if (exact && bank.getFor(store(), chatId, userId, id)?.pitch === idea.pitch) {
        return await send(chatId, `Эта идея уже в банке: /ideas show ${id}`);
      }

      return await sendButtons(chatId, userId, "similar", exact
        ? `У тебя уже есть идея с таким названием: ${id} «${title}». Развить её или обновить этой? Прежняя версия останется в истории.`
        : `Похоже на твою идею ${id} «${title}». Развить её или сохранить новую отдельно?`, [[
        { text: "🧬 Развить её", data: { evolve: id } },
        { text: exact ? "Обновить этой" : "💾 Сохранить отдельно", data: { save: shown } }
      ]]);
    } catch (error) {
      logger.error("Idea bank command error:", error);
      return send(chatId, "Банк идей сейчас недоступен. Попробуй позже.");
    }
  }

  // The idea to come back to with the daily spark, or null: without a bank, or when it cannot be read, the spark comes
  // alone.
  function forgottenOf(chatId, userId) {
    if (!BANK_ENABLED) return null;

    try {
      return bank.forgottenFor(store(), chatId, userId);
    } catch (error) {
      logger.error("Idea bank command error:", error);
      return null;
    }
  }

  async function closeForgotten(msg, id, status) {
    const chatId = msg.chat.id;

    try {
      const result = bank.setStatusFor(store(), chatId, msg.from?.id ?? chatId, id, status);

      return await send(chatId, result.ok
        ? `${REVISIT_STATUSES[status].done}: «${result.idea.title}». Больше о ней не напомню.`
        : "Идеи с таким кодом нет.");
    } catch (error) {
      logger.error("Idea bank command error:", error);
      return send(chatId, "Банк идей сейчас недоступен. Попробуй позже.");
    }
  }

  // Work of a press that needs no model, in the chat's queue and under the presser's session.
  function pressTask(query, work) {
    const msg = callbackMessage(query);

    return enqueueChatTask(msg.chat.id, () => withMessageAuth(msg, () => {
      if (messageAuthorized(msg)) return work(msg);
    }));
  }

  // /frame and /taste, and the buttons under them.
  async function profileCommand(kind, msg, argument) {
    const chatId = msg.chat.id;
    const userId = msg.from?.id ?? chatId;
    const reset = RESET_WORDS.includes(argument.trim().toLowerCase());

    try {
      if (kind === "taste") {
        if (!reset) return await showTaste(chatId, userId);

        tastes.resetTaste(chatId, userId);
        return await send(chatId, "Вкус забыт: искры снова берутся поровну.");
      }

      if (reset) {
        tastes.clearFrame(chatId, userId);
        return await send(chatId, "Рамки убраны.");
      }

      if (!argument.trim()) return await showFrame(chatId, userId);

      const { frame, unknown } = parseFrame(argument);

      if (unknown.length || !Object.keys(frame).length) {
        return await send(chatId, "Не понял рамки. Слова: вечер, выходные, неспешно · даром, деньги · windows, android · бизнес, контент, пет-проект, подарок, учёба. Навыки — в конце: /frame вечер навыки Python, рисую");
      }

      if (frame.skills && looksCredential(frame.skills)) {
        return await send(chatId, "Похоже на пароль или ключ: такое я не сохраняю.");
      }

      const saved = tastes.setFrame(chatId, userId, frame);

      return saved.ok ? await showFrame(chatId, userId) : await send(chatId, "Не получилось сохранить рамки: место закончилось.");
    } catch (error) {
      logger.error("Spark profile command error:", error);
      return send(chatId, "Рамки и вкус сейчас недоступны. Попробуй позже.");
    }
  }

  // Long texts are cut into Telegram-sized messages; the keyboard rides on the last one.
  async function send(chatId, text) {
    const parts = splitMessage(text);

    for (const [index, part] of parts.entries()) {
      await trySendMessage(bot, chatId, part, index === parts.length - 1 ? keyboard : undefined);
    }
  }

  // The card and the request to the model are two tasks of the chat queue, queued back to back in one go: nothing
  // else of this chat can run between them, so a second spark cannot overtake the ideas for the first one, and the
  // spark drawn last is the one the person read last. With an idle queue the card still comes at once. A broken
  // generator leaves the request empty, and the model is not asked at all.
  // `expectLast` (a button press) is checked again inside the task: if another spark became the last one meanwhile,
  // nothing is drawn and the model is not asked. `fixed` (a spark code) is shown as it is and recorded in the chat's
  // history as its last spark, like a drawn one.
  function spark(msg, topic, { expectLast, fixed, mode: modeId, chaos, ...options } = {}) {
    const chatId = msg.chat.id;
    const mode = modeById(modeId) || DEFAULT_MODE;
    const profile = profileFor(mode, chaos);
    const userId = msg.from?.id ?? chatId;
    let request = null;
    let fallback = null;

    const card = enqueueChatTask(chatId, () => withMessageAuth(msg, async () => {
      if (!messageAuthorized(msg)) return;
      if (expectLast && !sameSpark(history.recent(chatId).last, expectLast)) return;

      let drawn = null;

      try {
        if (fixed) {
          history.record(chatId, [fixed.spark], fixed.technique);
          drawn = { ok: true, sparks: [fixed.spark], technique: fixed.technique };
        } else {
          const { pools, weights, candidates, favor } = BANK_ENABLED ? tastes.tune(chatId, userId, profile) : profile;

          drawn = history.draw(chatId, rng, { ...options, pools, weights, candidates, favor });
        }
      } catch (error) {
        logger.error("Spark failed:", error);
      }

      if (!drawn?.ok) {
        await send(chatId, SPARK_FAILED);
        return;
      }

      const [first] = drawn.sparks;
      const rows = sparkRows(first, topic, { mode: mode.id, chaos: chaos === undefined ? undefined : profile.chaos });
      const keyboard = actions.create({ chatId, userId, kind: "spark", rows });
      const card = renderSparkCard(first, drawn.technique, { rerollHint: ideaToolsReady(chatId), mode, chaos: profile.chaos, code: sparkCodeOf(first, drawn.technique) });
      const sent = await trySendMessage(bot, chatId, card, { reply_markup: keyboard.markup });

      if (sent) {
        keyboard.attach(sent.message_id);
        clearKeyboard(bot, chatId, keyboard.previousMessageId);
      }

      // "Искра без AI": the sketch comes from the local algorithm, and the model is not asked at all.
      if (!mode.ai) {
        await send(chatId, localSketch(first, drawn.technique, { rng, frame: frameOf(msg), mode, topic }));
        return;
      }

      request = sparkRequest(topic, first, drawn.technique, mode, frameLine(msg, mode));
      fallback = () => localSketch(first, drawn.technique, { frame: frameOf(msg), mode, topic });
    }));
    const ideas = answerWithAi(bot, msg, () => request, { fallback: () => fallback?.() });

    return Promise.all([card, ideas]);
  }

  // A wrong or outdated code gets a hint; a random spark is never drawn in its place.
  async function sparkFromCode(msg, code) {
    const decoded = decodeSpark(code);

    if (!decoded.ok) {
      await send(msg.chat.id, SPARK_CODE_REFUSALS[decoded.error] || SPARK_CODE_REFUSALS.spark_code_invalid);
      return undefined;
    }

    return spark(msg, "", { fixed: decoded });
  }

  // /evolve, /combine and /project read ideas from the bank and hand them to the model. The model's answer is queued
  // behind this task, so the ideas it saves come after the ones it read.
  async function workOnIdeas(kind, msg, argument) {
    const chatId = msg.chat.id;
    const userId = msg.from?.id ?? chatId;
    const usage = {
      evolve: "Укажи код идеи из банка, например: /evolve a1b2c3d4. Коды — в /ideas.",
      combine: "Укажи коды двух идей, например: /combine a1b2c3d4 e5f6a7b8. Коды — в /ideas.",
      project: "Укажи код идеи и что нужно: /project a1b2c3d4 [план|тз|mvp|всё]. Коды — в /ideas."
    };

    if (!BANK_ENABLED) {
      await send(chatId, "Банк идей выключен, поэтому работать с сохранёнными идеями нельзя. Опиши идею текстом, и я её разовью.");
      return;
    }

    const read = (code) => (code ? bank.getFor(store(), chatId, userId, code) : null);
    // The request is built when the model's task starts, from the ideas as they are then: a second /evolve queued
    // behind the first one improves the version the first one saved, not the stale text read before it.
    const ask = (build, fallback) => answerWithAi(bot, msg, () => (messageAuthorized(msg) ? build() : null), fallback ? { fallback } : {});

    if (kind === "combine") {
      const [first, second] = argument.split(/[\s,+]+/).filter(Boolean).map(bank.normalizeId);
      const ideas = [read(first), read(second)];

      if (!first || !second || first === second) {
        await send(chatId, usage.combine);
      } else if (ideas.some((idea) => !idea)) {
        await send(chatId, "Не нашёл одну из идей: проверь коды в /ideas.");
      } else {
        ask(() => {
          const fresh = [read(first), read(second)];

          return fresh.every(Boolean) ? combineRequest(...fresh, { canSave: ideaToolsReady(chatId) }) : null;
        });
      }

      return;
    }

    const { code, kind: projectKind } = kind === "project" ? parseProjectArgument(argument) : { code: bank.normalizeId(argument), kind: null };
    const idea = read(code);

    if (!code) {
      await send(chatId, usage[kind]);
    } else if (!idea) {
      await send(chatId, "Идеи с таким кодом нет. Коды — в /ideas.");
    } else if (kind === "evolve") {
      ask(() => {
        const fresh = read(code);

        return fresh ? evolveRequest(fresh, { canSave: ideaToolsReady(chatId) }) : null;
      });
    } else {
      ask(() => {
        const fresh = read(code);

        return fresh ? projectRequest(fresh, projectKind, frameLine(msg)) : null;
      }, () => localProject(read(code) || idea, projectKind, frameOf(msg)));
    }
  }

  async function showIdeas(msg, argument) {
    const chatId = msg.chat.id;
    const userId = msg.from?.id ?? chatId;
    const [word = "", ...rest] = argument.split(/\s+/);
    const tail = rest.join(" ").trim().toLowerCase();

    try {
      if (["del", "delete", "удалить"].includes(word.toLowerCase())) {
        const code = bank.normalizeId(tail);

        if (!code) {
          await send(chatId, "Укажи код идеи из списка, например: /ideas del a1b2c3d4");
        } else {
          const removed = bank.removeIdeaFor(store(), chatId, userId, code);
          const cancelled = removed.reminders_cancelled ? ` Отменено напоминаний о ней: ${removed.reminders_cancelled}.` : "";

          await send(chatId, removed.ok ? `Идея удалена.${cancelled}` : "Идеи с таким кодом нет.");
        }
      } else if (word.toLowerCase() === "show") {
        const code = bank.normalizeId(tail);

        if (!code) {
          await send(chatId, "Укажи код идеи из списка, например: /ideas show a1b2c3d4");
          return;
        }

        const ideaStore = store();
        const idea = bank.getFor(ideaStore, chatId, userId, code);
        const reminder = idea ? ideaReminders(ideaStore, chatId, userId)[idea.id] : null;

        await send(chatId, idea ? renderIdeaCard(idea, { reminder, timeZone: CONFIG.BOT_TIMEZONE }) : "Идеи с таким кодом нет.");
      } else if (["history", "история"].includes(word.toLowerCase())) {
        const code = bank.normalizeId(tail);
        const found = code ? bank.historyFor(store(), chatId, userId, code) : null;

        await send(chatId, !code ? "Укажи код идеи, например: /ideas history a1b2c3d4" : found ? renderHistory(found) : "Идеи с таким кодом нет.");
      } else if (["revert", "вернуть"].includes(word.toLowerCase())) {
        const [rawCode = "", rawRev = ""] = tail.split(/\s+/);
        const code = bank.normalizeId(rawCode);
        const rev = Number(rawRev);

        if (!code || !Number.isInteger(rev) || rev < 1) {
          await send(chatId, "Укажи код идеи и номер версии, например: /ideas revert a1b2c3d4 2. Номера — в /ideas history код.");
        } else {
          const result = bank.revertFor(store(), chatId, userId, code, rev);
          const refusals = {
            not_found: "Идеи с таким кодом нет.",
            version_not_found: `Такой версии нет. Посмотри номера: /ideas history ${code}`,
            title_taken: "Название этой версии уже занято другой идеей: сначала переименуй ту идею."
          };

          await send(chatId, result.ok
            ? `Вернул версию ${rev}: «${result.idea.title}». Текущая стала версией в истории, её тоже можно вернуть.`
            : refusals[result.error] || "Не получилось вернуть версию.");
        }
      } else if (["export", "экспорт"].includes(word.toLowerCase()) && tail === "json") {
        const { ideas } = bank.listFor(store(), chatId, userId, { limit: bank.IDEA_LIMITS.perScope });

        if (!ideas.length) {
          await send(chatId, EMPTY_BANK);
        } else {
          const date = dateStamp();
          const json = JSON.stringify({ exported: date, ideas }, null, 2);

          await bot.sendDocument(chatId, Buffer.from(redact(json)), {}, { filename: `ideas-${date}.json`, contentType: "application/json" });
        }
      } else if (["export", "экспорт"].includes(word.toLowerCase()) && !tail) {
        const { ideas } = bank.listFor(store(), chatId, userId, { limit: bank.IDEA_LIMITS.perScope });

        if (!ideas.length) {
          await send(chatId, EMPTY_BANK);
        } else {
          const date = dateStamp();

          await bot.sendDocument(chatId, Buffer.from(redact(renderIdeasMarkdown(ideas, date))), {}, { filename: `ideas-${date}.md`, contentType: "text/markdown" });
        }
      } else if (["clear", "очистить"].includes(word.toLowerCase())) {
        const { total } = bank.listFor(store(), chatId, userId, { limit: 1 });

        if (!total) {
          await send(chatId, EMPTY_BANK);
        } else if (!["yes", "да"].includes(tail)) {
          await send(chatId, `Это удалит все идеи (${total}) без возврата. Подтверди: /ideas clear да`);
        } else {
          await send(chatId, `Удалено идей: ${bank.clearFor(store(), chatId, userId)}.`);
        }
      } else {
        const { status, query, page } = parseIdeasArgument(argument);
        const result = bank.listFor(store(), chatId, userId, { query, status: status || undefined, limit: SHOWN_IDEAS, offset: (page - 1) * SHOWN_IDEAS });
        const bankTotal = status ? bank.countsFor(store(), chatId, userId).total : result.total;
        const reminders = result.ideas.length ? ideaReminders(store(), chatId, userId) : {};

        await send(chatId, renderIdeas(result, { query, status, page, bankTotal, reminders }));
      }
    } catch (error) {
      logger.error("Idea bank command error:", error);
      await send(chatId, "Банк идей сейчас недоступен. Попробуй позже.");
    }
  }

  // "/word android кофе" asks at once; "/word android" waits for the word; without a platform the buttons ask for it.
  async function word(msg, argument) {
    const chatId = msg.chat.id;
    const userId = msg.from?.id ?? chatId;
    const { platform, word: typed } = parseWordArgument(argument);

    if (platform && typed) {
      waits.cancel(chatId, userId);
      return answerWithAi(bot, msg, wordRequest(platform, typed));
    }

    if (platform) {
      waits.start(chatId, userId, platform);
      return send(chatId, askWord(platform));
    }

    waits.cancel(chatId, userId);
    const buttons = actions.create({ chatId, userId, kind: "word", rows: platformRows(typed) });
    const sent = await trySendMessage(bot, chatId, ASK_PLATFORM, { reply_markup: buttons.markup });

    if (sent) {
      buttons.attach(sent.message_id);
      clearKeyboard(bot, chatId, buttons.previousMessageId);
    }

    return undefined;
  }

  async function run(kind, msg, argument) {
    switch (kind) {
      case "word":
        return word(msg, argument);
      case "idea":
        return argument ? answerWithAi(bot, msg, [`Придумай идеи по теме: ${argument}`, frameLine(msg)].filter(Boolean).join("\n")) : spark(msg, "");
      case "spark": {
        const { code, shape, mode, chaos, topic } = parseSparkArgument(argument);

        return code ? sparkFromCode(msg, code) : spark(msg, topic, { shape, mode, chaos });
      }
      case "modes":
        return send(msg.chat.id, renderModes());
      case "challenge": {
        const today = drawChallenge();

        return argument ? answerWithAi(bot, msg, challengeRequest(today, argument)) : send(msg.chat.id, renderChallenge(today));
      }
      case "evolve":
      case "combine":
      case "project":
        return enqueueChatTask(msg.chat.id, () => withMessageAuth(msg, () => {
          if (messageAuthorized(msg)) return workOnIdeas(kind, msg, argument);
        }));
      case "brainstorm":
        return argument ? answerWithAi(bot, msg, [`Устрой мозговой штурм по теме: ${argument}`, frameLine(msg)].filter(Boolean).join("\n")) : send(msg.chat.id, BRAINSTORM_HINT);
      case "frame":
      case "taste":
        return enqueueChatTask(msg.chat.id, () => withMessageAuth(msg, () => {
          if (messageAuthorized(msg)) return profileCommand(kind, msg, argument);
        }));
      case "techniques":
        return send(msg.chat.id, renderTechniques());
      case "ideas":
        return enqueueChatTask(msg.chat.id, () => withMessageAuth(msg, () => {
          if (messageAuthorized(msg)) return showIdeas(msg, argument);
        }));
      default:
        return undefined;
    }
  }

  return {
    // A typed command is not seen by the text handler, so the duplicate-delivery check happens here.
    async command(kind, msg) {
      if (claimIncomingMessage(msg)) {
        await run(kind, msg, argumentOf(msg.text));
      }
    },
    // A keyboard button arrives as ordinary text: the text handler has already claimed and admitted it.
    async button(kind, msg) {
      await run(kind, msg, "");
    },
    // "/start spark_<код>", directly or right after a password login.
    sparkFromCode,
    // A text after a platform was chosen is the word. False when nothing is awaited from this person here.
    async wordReply(msg, text) {
      const chatId = msg.chat.id;
      const platform = waits.take(chatId, msg.from?.id ?? chatId);
      const typed = cleanWord(text);

      if (!platform || !typed) {
        return false;
      }

      await answerWithAi(bot, msg, wordRequest(platform, typed));
      return true;
    },
    cancelWord(chatId, userId) {
      waits.cancel(chatId, userId);
    },
    // A platform pressed under "🔤 Идея по слову": with a word from /word the model is asked at once, else the bot
    // waits for the word.
    wordButton(query, entry) {
      const { platform, word: typed = "" } = entry.data;

      if (!PLATFORMS[platform]) {
        return { refuse: "Кнопка устарела" };
      }

      const msg = callbackMessage(query);

      if (typed) {
        return { run: () => answerWithAi(bot, msg, wordRequest(platform, typed)) };
      }

      return { run: async () => {
        waits.start(msg.chat.id, msg.from?.id ?? msg.chat.id, platform);
        clearKeyboard(bot, msg.chat.id, query.message.message_id);
        await send(msg.chat.id, askWord(platform));
      } };
    },
    // Called by the reminder scheduler at the time of /daily. Throws when the card could not be sent, so that the
    // scheduler tries again. The spark becomes the chat's last one, so "поменяй поворот" works on it too.
    async deliverDaily({ chatId, userId }) {
      const drawing = profileFor(DEFAULT_MODE);
      const { pools, weights, candidates, favor } = BANK_ENABLED ? tastes.tune(chatId, userId, drawing) : drawing;
      const drawn = history.draw(chatId, rng, { pools, weights, candidates, favor });

      if (!drawn.ok) {
        throw new Error(drawn.error);
      }

      const [first] = drawn.sparks;
      const forgotten = forgottenOf(chatId, userId);
      const keyboard = actions.create({ chatId, userId, kind: "daily", anySession: true, rows: [
        [{ text: "💡 Идеи к этой искре", data: { spark: first, technique: drawn.technique.id } }],
        ...(forgotten ? [revisitRow(forgotten)] : [])
      ] });
      const sent = await bot.sendMessage(chatId, renderDailyCard(first, drawn.technique, forgotten), { reply_markup: keyboard.markup });

      keyboard.attach(sent.message_id);
      clearKeyboard(bot, chatId, keyboard.previousMessageId);

      // Only after the card has arrived; a failure here must not send the whole card again.
      if (forgotten) {
        try {
          bank.markRevisitedFor(store(), chatId, userId, forgotten.id);
        } catch (error) {
          logger.error("Idea bank command error:", error);
        }
      }
    },
    // The pressed spark becomes the chat's last one again inside the chat task, right before the model is asked, like a
    // spark code: a spark drawn after it (or the history expiring before the 24-hour button) must not be what
    // "поменяй поворот" changes then.
    dailyButton(query, entry) {
      if (entry.data.revisit) {
        const { revisit: id, status } = entry.data;

        return { run: () => pressTask(query, (msg) => (status ? closeForgotten(msg, id, status) : workOnIdeas("evolve", msg, id))) };
      }

      const technique = techniqueById(entry.data.technique);

      if (!technique) {
        return { refuse: "Кнопка устарела" };
      }

      const msg = callbackMessage(query);
      const { spark: pressed } = entry.data;

      return { run: () => answerWithAi(bot, msg, () => {
        if (!messageAuthorized(msg)) return null;
        history.record(msg.chat.id, [pressed], technique);
        return sparkRequest("", pressed, technique, DEFAULT_MODE, frameLine(msg));
      }) };
    },
    // A press under a reply with ideas is the words a person would type. Saving or growing an idea also says that the
    // spark behind it was a good one, when the chat still has one.
    ideasButton(query, entry) {
      const { text, save } = entry.data;

      if (save) return { run: () => pressTask(query, () => saveShown(query, save)) };

      const kind = text.startsWith("сохрани") ? "save" : text.startsWith("развей") ? "develop" : null;

      return { run: () => {
        if (kind) learn(query, kind, history.recent(query.message.chat.id).last);
        return answerWithAi(bot, callbackMessage(query), text);
      } };
    },
    // The answer to "похоже на твою идею": develop the saved one or keep the new one too.
    similarButton(query, entry) {
      const { evolve, save } = entry.data;

      return { run: () => pressTask(query, (msg) => (evolve ? workOnIdeas("evolve", msg, evolve) : saveShown(query, save, { force: true }))) };
    },
    // The buttons under /frame and /taste.
    profileButton(query, entry) {
      const { preset, clear } = entry.data;
      const run = (kind, argument) => ({ run: () => pressTask(query, (msg) => profileCommand(kind, msg, argument)) });

      if (clear) return run(clear, RESET_WORDS[0]);

      return PRESETS[preset] ? run("frame", Object.values(PRESETS[preset].frame).join(" ")) : { refuse: "Кнопка устарела" };
    },
    // A press under a spark card (src/handlers/actions.js). Only the spark that is still the chat's last one can be
    // changed: an older card would redraw something the person is no longer looking at.
    sparkButton(query, entry) {
      const { spark: shown, topic = "", reroll, shape, mode, chaos, view, rate, vote } = entry.data;
      const chatId = query.message.chat.id;

      // A vote is about the card itself, so it counts even when another spark came after it.
      if (rate) {
        if (vote.done) return { refuse: "Эта искра уже оценена" };
        if (!learn(query, rate, shown)) return { refuse: "Не получилось запомнить" };

        vote.done = true;
        return { refuse: rate === "like" ? "👍 Учту: похожего будет больше" : "👎 Учту: похожего будет меньше" };
      }

      if (view === "frame") {
        return { run: () => pressTask(query, (msg) => profileCommand("frame", msg, "")) };
      }

      const recent = history.recent(chatId);

      if (!sameSpark(recent.last, shown)) {
        return { refuse: "Эта искра уже не последняя" };
      }

      const msg = callbackMessage(query);

      // "🧠 Глубже" and "📦 Без AI" keep the spark and its technique: no new card, only a new answer to it.
      if (view) {
        const technique = techniqueById(recent.lastTechnique) || TECHNIQUES[0];

        if (view === "local") {
          return { run: () => enqueueChatTask(chatId, () => withMessageAuth(msg, async () => {
            if (messageAuthorized(msg)) await send(chatId, localSketch(shown, technique, { frame: frameOf(msg), mode: modeById(mode), topic }));
          })) };
        }

        return { run: () => answerWithAi(bot, msg, () => (messageAuthorized(msg) ? sparkRequest(topic, shown, technique, modeById("deep"), frameLine(msg, modeById(mode))) : null), {
          fallback: () => localSketch(shown, technique, { frame: frameOf(msg), mode: modeById(mode), topic })
        }) };
      }

      if (reroll && Object.hasOwn(shown, reroll)) {
        learn(query, "reroll", shown, reroll);
      }

      return { run: () => spark(msg, topic, reroll ? { reroll: [reroll], expectLast: shown, mode, chaos } : { shape, expectLast: shown, mode, chaos }) };
    }
  };
}

module.exports = {
  IDEA_BUTTONS,
  IDEA_COMMANDS,
  startSparkCode,
  sparkRows,
  lifecycleHooks,
  kindForButton,
  argumentOf,
  platformRows,
  createIdeaCommands
};
