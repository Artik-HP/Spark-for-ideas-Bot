const { parseArgs } = require("./companion/args");
const { looksCredential } = require("./companion/secrets");
const { scheduleReminder } = require("./companion/reminders");
const { LIMITS } = require("./companion/rules");
const { comparableText } = require("./utils/text");
const bank = require("./ideas/bank");

// The file of /export brought into another bank: from the bot to the application or between two computers. The file is
// not trusted (it can be edited by hand), so every entry passes the same rules as an answer of the model. Nothing that
// is already there changes; a second import of the same file adds nothing.

const VERSION = 1;
// The lab alone may hold 10 MB.
const MAX_CHARS = 20 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const { titleChars, pitchChars, nextChars, tags, tagChars } = bank.IDEA_LIMITS;

const IDEA = {
  id: { type: "string", max: 24 },
  title: { type: "string", max: titleChars, required: true },
  pitch: { type: "string", lines: true, max: pitchChars, required: true },
  tags: { type: "list", maxItems: tags, item: { type: "string", max: tagChars }, default: [] },
  next_step: { type: "string", min: 0, max: nextChars, default: "" },
  status: { type: "enum", values: bank.IDEA_STATUSES, default: "new" },
  saved: { type: "string", max: 10 }
};
const FACT = { text: { type: "string", max: LIMITS.factChars, required: true }, saved: { type: "string", max: 10 } };
const REMINDER = { id: { type: "string", max: 24 }, chatId: { type: "string", max: 40 }, text: { type: "string", max: 200, required: true }, due: { type: "string", max: 40, required: true }, ideaId: { type: "string", max: 24 } };

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

// { [chatId]: [entry, …] } → [entry, …]: here all chats of the person become one bank.
const allChats = (group) => (isObject(group) ? Object.values(group).filter(Array.isArray).flat() : []);

const savedDay = (idea) => (DAY.test(idea?.saved || "") ? idea.saved : "");

function dayOf(saved, now) {
  const at = DAY.test(saved || "") ? Date.parse(`${saved}T12:00:00Z`) : NaN;

  return Number.isFinite(at) ? Math.min(at, now) : now;
}

function parseExport(text) {
  if (typeof text !== "string" || text.length > MAX_CHARS) {
    return { ok: false, error: "file_too_large" };
  }

  let file;

  try {
    file = JSON.parse(text);
  } catch {
    return { ok: false, error: "not_json" };
  }

  if (!isObject(file) || !["ideaBank", "facts", "reminders", "sparkProfile", "dailySpark", "lab"].some((name) => file[name])) {
    return { ok: false, error: "not_an_export" };
  }

  if (file.version !== VERSION) {
    return { ok: false, error: "unknown_version" };
  }

  return {
    ok: true,
    file: {
      ideas: allChats(file.ideaBank).slice(0, MAX_ENTRIES),
      facts: allChats(file.facts).slice(0, MAX_ENTRIES),
      reminders: (Array.isArray(file.reminders) ? file.reminders : []).slice(0, MAX_ENTRIES),
      profiles: isObject(file.sparkProfile) ? Object.values(file.sparkProfile).filter(isObject) : [],
      daily: isObject(file.dailySpark) ? file.dailySpark : null,
      // Goes into its own storage: LabService.importData().
      lab: isObject(file.lab) ? file.lab : null
    }
  };
}

// Runs inside store.change() (or on a copy, for a preview). Answers how much was added, was there already, did not fit
// or was refused (`skipped`: damaged, or looks like a password).
function mergeExport(data, { chatId, userId, name = "" }, file, now) {
  const scope = bank.scopeKey(chatId, userId);
  const report = {
    ideas: { added: 0, known: 0, noRoom: 0, skipped: 0 },
    facts: { added: 0, known: 0, noRoom: 0, skipped: 0 },
    reminders: { added: 0, known: 0, noRoom: 0, skipped: 0, past: 0 }
  };
  // The code of an idea in the file → its code here: reminders are tied by it.
  const codes = new Map();

  // The newest first, of all chats together: the bank lists them in this order, and when there is little room, the
  // latest ideas are the ones that stay.
  for (const raw of [...file.ideas].sort((a, b) => savedDay(b).localeCompare(savedDay(a)))) {
    const parsed = parseArgs(raw, IDEA);

    if (!parsed.ok || looksCredential([parsed.value.title, parsed.value.pitch, parsed.value.next_step, ...parsed.value.tags].join(" "))) {
      report.ideas.skipped += 1;
      continue;
    }

    const idea = parsed.value;
    const list = data.ideas[scope] || [];
    const code = bank.normalizeId(idea.id);
    // The same title or the same code is the same idea, even if one of them has been edited since.
    const same = list.find((entry) => entry.id === code || bank.titleKey(entry.title) === bank.titleKey(idea.title));

    if (same) {
      codes.set(code, same.id);
      report.ideas.known += 1;
      continue;
    }

    const at = dayOf(idea.saved, now);
    const added = bank.addIdea(data, scope, { title: idea.title, pitch: idea.pitch, tags: bank.cleanTags(idea.tags), next: idea.next_step }, at);

    if (!added.ok) {
      report.ideas.noRoom += 1;
      continue;
    }

    const stored = data.ideas[scope].find((entry) => entry.id === added.id);

    stored.status = idea.status;
    if (code) stored.id = code;
    codes.set(code, stored.id);
    report.ideas.added += 1;
  }

  for (const raw of file.facts) {
    const parsed = parseArgs(raw, FACT);

    if (!parsed.ok || looksCredential(parsed.value.text)) {
      report.facts.skipped += 1;
      continue;
    }

    const list = data.facts[scope] ||= [];

    if (list.some((fact) => comparableText(fact.text) === comparableText(parsed.value.text))) {
      report.facts.known += 1;
    } else if (list.length >= LIMITS.factsPerScope) {
      report.facts.noRoom += 1;
    } else {
      list.push({ text: parsed.value.text, at: dayOf(parsed.value.saved, now) });
      report.facts.added += 1;
    }
  }

  if (data.facts[scope] && !data.facts[scope].length) delete data.facts[scope];

  for (const raw of file.reminders) {
    const parsed = parseArgs(raw, REMINDER);
    const due = parsed.ok ? Date.parse(parsed.value.due) : NaN;

    if (!parsed.ok || !Number.isFinite(due) || looksCredential(parsed.value.text)) {
      report.reminders.skipped += 1;
      continue;
    }

    const { text } = parsed.value;

    if (data.reminders.some((item) => item.userId === String(userId) && item.dueAt === due && item.text === text)) {
      report.reminders.known += 1;
      continue;
    }

    const ideaId = codes.get(bank.normalizeId(parsed.value.ideaId)) || null;
    const added = scheduleReminder(data, { chatId: String(chatId), userId: String(userId), name, isGroup: false, now: () => now }, { text, at: new Date(due).toISOString(), ideaId });

    if (added.ok) report.reminders.added += 1;
    else if (added.error === "time_is_in_the_past_or_too_soon") report.reminders.past += 1;
    else if (added.error.startsWith("too_many")) report.reminders.noRoom += 1;
    else report.reminders.skipped += 1;
  }

  return report;
}

module.exports = { MAX_CHARS, VERSION, mergeExport, parseExport };
