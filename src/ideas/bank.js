const crypto = require("crypto");
const { comparableText, searchTokens } = require("../utils/text");
const { rankByQuery } = require("../utils/search");

// The idea bank: ideas a person decided to keep. They live in the companion store (src/companion/store.js) under
// data.ideas["<chatId>:<userId>"], exactly like saved facts: private to the person in that chat, so ideas from a
// one-to-one chat never surface in a group. The mutating functions take the plain data object and are meant to run
// inside store.change(), where a result with ok:false discards the whole copy. Nothing here touches disk or the
// clock on its own: `now` is passed in.

const IDEA_LIMITS = {
  scopes: 5000,
  perScope: 200,
  titleChars: 80,
  pitchChars: 600,
  nextChars: 200,
  tags: 5,
  tagChars: 24,
  listMax: 20,
  promptTitles: 5,
  // Idea Evolution: earlier versions kept per idea. Small on purpose: 200 ideas × 5 versions still fit the store.
  versions: 5
};

const IDEA_STATUSES = ["new", "exploring", "done", "parked"];
const STATUS_ICONS = { new: "🆕", exploring: "🔍", done: "✅", parked: "💤" };
const ID_PATTERN = /^[0-9a-f]{8}$/;

const ok = (extra = {}) => ({ ok: true, ...extra });
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });

function scopeKey(chatId, userId) {
  return `${chatId}:${userId}`;
}

// "#A1B2C3D4", "a1b2c3d4." and " a1b2c3d4 " are the same code: people and models copy it with the list's decoration.
// Returns the bare code or null.
function normalizeId(raw) {
  const code = String(raw ?? "").toLowerCase().replace(/^[#№\s]+/, "").replace(/[\s.,;:!?)]+$/, "");

  return ID_PATTERN.test(code) ? code : null;
}

// "Кофейня-библиотека", "кофейня библиотека" and "Кофейня — библиотека!" name one idea.
function titleKey(title) {
  return comparableText(title);
}

function newId(list) {
  let id;

  do {
    id = crypto.randomBytes(4).toString("hex");
  } while (list.some((idea) => idea.id === id));

  return id;
}

function cleanTags(tags) {
  return [...new Set(tags.map((tag) => tag.replace(/^#+/, "").trim().toLowerCase()).filter(Boolean))];
}

// How alike two ideas must be to count as the same one, by shared word stems (Dice, 0..1). Close titles need support
// from the text unless they share two words; close texts are enough alone when they
// share enough words (two short pitches of common words prove nothing). Words, not meaning: the same thought in
// other words is not found, and that is better than nagging about ideas that only share a subject.
const SIMILAR = { title: 0.8, sharedTitleWords: 2, supportText: 0.3, text: 0.55, sharedTextWords: 5, minWordChars: 4 };

function stems(text) {
  return new Set(searchTokens(text).filter((word) => word.length >= SIMILAR.minWordChars));
}

function likeness(a, b) {
  const shared = [...a].filter((word) => b.has(word)).length;

  return { shared, dice: a.size && b.size ? (2 * shared) / (a.size + b.size) : 0 };
}

// The person's idea most like this one: { id, title, exact }, or null. `exact` means the very same title, which
// addIdea treats as an update of that idea.
function findSimilar(data, scope, { title, pitch }) {
  const list = data.ideas[scope] || [];
  const same = list.find((idea) => titleKey(idea.title) === titleKey(title));

  if (same) {
    return { id: same.id, title: same.title, exact: true };
  }

  const [ownTitle, ownText] = [stems(title), stems(`${title} ${pitch}`)];
  let best = null;

  for (const idea of list) {
    const titles = likeness(ownTitle, stems(idea.title));
    const texts = likeness(ownText, stems(`${idea.title} ${idea.pitch}`));
    const closeTitle = titles.dice >= SIMILAR.title && (titles.shared >= SIMILAR.sharedTitleWords || texts.dice >= SIMILAR.supportText);
    const closeText = texts.dice >= SIMILAR.text && texts.shared >= SIMILAR.sharedTextWords;
    const rank = titles.dice + texts.dice;

    if ((closeTitle || closeText) && (!best || rank > best.rank)) {
      best = { rank, idea };
    }
  }

  return best ? { id: best.idea.id, title: best.idea.title, exact: false } : null;
}

// The shape the model (and the /ideas command) sees: no internals, dates as plain days.
function describeIdea(idea) {
  return {
    id: idea.id,
    title: idea.title,
    pitch: idea.pitch,
    tags: idea.tags,
    next_step: idea.next || null,
    status: idea.status,
    saved: new Date(idea.updatedAt).toISOString().slice(0, 10)
  };
}

// Idea Evolution. Before the content of an idea changes (title, pitch, tags, next step; not the status), its previous
// content is kept as a version: idea.rev counts the versions (1 = as first saved), idea.versions holds the last few
// earlier ones, oldest first. A change that leaves the content as it was makes no version. Old ideas without these
// fields are version 1 with no history: no migration is needed.
const CONTENT_FIELDS = ["title", "pitch", "tags", "next"];

function contentOf(idea) {
  return { title: idea.title, pitch: idea.pitch, tags: [...idea.tags], next: idea.next || "" };
}

function sameContent(a, b) {
  return CONTENT_FIELDS.every((field) => JSON.stringify(a[field] ?? "") === JSON.stringify(b[field] ?? ""));
}

// Call with the idea still unchanged and the content it is about to get.
function keepVersion(idea, next, note) {
  if (sameContent(contentOf(idea), { ...contentOf(idea), ...next })) {
    return false;
  }

  const rev = idea.rev || 1;

  idea.versions = [...(idea.versions || []), { rev, ...contentOf(idea), at: idea.updatedAt, ...(idea.note ? { note: idea.note } : {}) }]
    .slice(-IDEA_LIMITS.versions);
  idea.rev = rev + 1;

  if (note) {
    idea.note = note;
  } else {
    delete idea.note;
  }

  return true;
}

// Saving a title that is already in the bank (up to case, "ё" and punctuation) updates that idea instead of piling up
// near-duplicates. The answer carries the idea as stored, so the model can confirm exactly what was kept.
function addIdea(data, scope, { title, pitch, tags = [], next = "" }, now) {
  if (!data.ideas[scope] && Object.keys(data.ideas).length >= IDEA_LIMITS.scopes) {
    return fail("store_full");
  }

  const list = data.ideas[scope] ||= [];
  const same = list.find((idea) => titleKey(idea.title) === titleKey(title));

  if (same) {
    keepVersion(same, { pitch, tags: tags.length ? tags : same.tags, next: next || same.next });
    same.pitch = pitch;
    same.tags = tags.length ? tags : same.tags;
    same.next = next || same.next;
    same.updatedAt = now;
    return ok({ id: same.id, updated: true, total: list.length, idea: describeIdea(same) });
  }

  if (list.length >= IDEA_LIMITS.perScope) {
    return fail("too_many_ideas", { max: IDEA_LIMITS.perScope, hint: "Ask the person which ideas to delete or mark as done." });
  }

  const idea = { id: newId(list), title, pitch, tags, next, status: "new", createdAt: now, updatedAt: now };

  list.push(idea);
  return ok({ id: idea.id, saved: true, total: list.length, idea: describeIdea(idea) });
}

// Reminders tied to ideas that are being deleted go with them, inside the same store.change(): a refused write keeps
// both the idea and its reminders. Returns how many were cancelled.
function cancelIdeaReminders(data, scope, ids) {
  if (!Array.isArray(data.reminders)) {
    return 0;
  }

  const before = data.reminders.length;

  data.reminders = data.reminders.filter((item) => !(item.ideaId && ids.includes(item.ideaId) && `${item.chatId}:${item.userId}` === scope));
  return before - data.reminders.length;
}

// `note` (optional) says why the content changed ("совет критика", "эволюция"): it is kept with the new version.
function updateIdea(data, scope, id, changes, remove, now, note = "") {
  const list = data.ideas[scope] || [];
  const idea = list.find((entry) => entry.id === id);

  if (!idea) {
    return fail("not_found", { id });
  }

  if (remove) {
    data.ideas[scope] = list.filter((entry) => entry !== idea);

    if (!data.ideas[scope].length) {
      delete data.ideas[scope];
    }

    const cancelled = cancelIdeaReminders(data, scope, [id]);

    return ok({ id, deleted: true, ...(cancelled ? { reminders_cancelled: cancelled } : {}) });
  }

  const clash = changes.title && list.find((entry) => entry !== idea && titleKey(entry.title) === titleKey(changes.title));

  if (clash) {
    return fail("title_taken", { id: clash.id });
  }

  const fields = Object.fromEntries(Object.entries(changes).map(([field, value]) => [field === "next_step" ? "next" : field, value]));
  const versioned = keepVersion(idea, Object.fromEntries(Object.entries(fields).filter(([field]) => CONTENT_FIELDS.includes(field))), note);

  for (const [field, value] of Object.entries(fields)) {
    idea[field] = value;
  }

  idea.updatedAt = now;
  return ok({ id, updated: true, idea: describeIdea(idea), ...(versioned ? { version: idea.rev } : {}) });
}

// The history of one idea: the current version and the kept earlier ones, newest first.
function historyOf(idea) {
  const current = { rev: idea.rev || 1, ...contentOf(idea), at: idea.updatedAt, current: true, ...(idea.note ? { note: idea.note } : {}) };

  return [current, ...(idea.versions || []).slice().reverse()];
}

// Brings an earlier version back. The content being replaced becomes a version itself, so a revert can be reverted.
function revertIdea(data, scope, id, rev, now) {
  const idea = (data.ideas[scope] || []).find((entry) => entry.id === id);

  if (!idea) {
    return fail("not_found", { id });
  }

  const target = (idea.versions || []).find((version) => version.rev === rev);

  if (!target) {
    return fail("version_not_found", { id, versions: (idea.versions || []).map((version) => version.rev) });
  }

  const clash = (data.ideas[scope] || []).find((entry) => entry !== idea && titleKey(entry.title) === titleKey(target.title));

  if (clash) {
    return fail("title_taken", { id: clash.id });
  }

  keepVersion(idea, contentOf(target), `возврат к версии ${rev}`);
  Object.assign(idea, contentOf(target));
  idea.updatedAt = now;
  return ok({ id, reverted_to: rev, version: idea.rev, idea: describeIdea(idea) });
}

function historyFor(store, chatId, userId, id) {
  const scope = scopeKey(chatId, userId);

  return store.view((data) => {
    const idea = data.ideas[scope]?.find((entry) => entry.id === id);
    return idea ? { idea: describeIdea(idea), versions: historyOf(idea) } : null;
  });
}

function revertFor(store, chatId, userId, id, rev, now = Date.now()) {
  return store.change((data) => revertIdea(data, scopeKey(chatId, userId), id, rev, now));
}

// Newest first. With a query, ideas are ranked by how many of its words they contain and others are left out
// (src/utils/search.js); `guessed` lists the words found only as typos, so the answer can say so.
// `offset` pages through a long bank; `has_more` says whether a next page exists.
function listIdeas(data, scope, { query, status, limit = 10, offset = 0 } = {}) {
  const newest = (data.ideas[scope] || []).filter((idea) => !status || idea.status === status).sort((a, b) => b.updatedAt - a.updatedAt);
  const total = newest.length;
  const { ranked, guessed } = rankByQuery(newest, (idea) => `${idea.title} ${idea.pitch} ${idea.tags.join(" ")}`, query);
  const ideas = ranked || newest;

  return {
    total,
    matched: ideas.length,
    ideas: ideas.slice(offset, offset + limit).map(describeIdea),
    ...(offset ? { offset } : {}),
    ...(guessed.length ? { guessed } : {}),
    has_more: offset + limit < ideas.length
  };
}

function listFor(store, chatId, userId, options = {}) {
  return store.view((data) => listIdeas(data, scopeKey(chatId, userId), options));
}

function getFor(store, chatId, userId, id) {
  const scope = scopeKey(chatId, userId);

  return store.view((data) => {
    const idea = data.ideas[scope]?.find((entry) => entry.id === id);
    return idea ? describeIdea(idea) : null;
  });
}

// Used by "/ideas del код": the whole answer, with reminders_cancelled when the idea had reminders.
function removeIdeaFor(store, chatId, userId, id) {
  return store.change((data) => updateIdea(data, scopeKey(chatId, userId), id.toLowerCase(), {}, true, 0));
}

// True when something was removed.
function removeFor(store, chatId, userId, id) {
  return removeIdeaFor(store, chatId, userId, id).ok;
}

// Used by "/ideas clear". Returns how many ideas were removed; their reminders go too.
function clearFor(store, chatId, userId) {
  const result = store.change((data) => {
    const scope = scopeKey(chatId, userId);
    const list = data.ideas[scope] || [];

    if (!list.length) {
      return fail("empty");
    }

    delete data.ideas[scope];
    cancelIdeaReminders(data, scope, list.map((idea) => idea.id));
    return ok({ removed: list.length });
  });

  return result.ok ? result.removed : 0;
}

// How many ideas the person keeps in this chat, in total and per status: for /status.
function countsFor(store, chatId, userId) {
  return store.view((data) => {
    const list = data.ideas[scopeKey(chatId, userId)] || [];
    const counts = Object.fromEntries(IDEA_STATUSES.map((status) => [status, 0]));

    for (const idea of list) {
      counts[idea.status] = (counts[idea.status] || 0) + 1;
    }

    return { total: list.length, counts };
  });
}

// Forgotten ideas: new or in work, untouched for two weeks. The daily spark offers one of them now and then: the one
// left alone the longest, the same idea at most once in two weeks and any idea at most once in three days, so that a big
// old bank does not turn into daily nagging. An idea with a reminder already has its own way back. `revisitedAt` is when
// it was offered; it is not a change of the idea, so it moves neither the date of the idea nor its place in the list.
const DAY_MS = 24 * 60 * 60 * 1000;
const REVISIT = { idleMs: 14 * DAY_MS, gapMs: 3 * DAY_MS, statuses: ["new", "exploring"] };

function forgottenIdea(data, scope, now) {
  const list = data.ideas[scope] || [];

  if (list.some((idea) => now - (idea.revisitedAt || 0) < REVISIT.gapMs)) {
    return null;
  }

  const reminded = new Set((data.reminders || []).filter((item) => item.ideaId && `${item.chatId}:${item.userId}` === scope).map((item) => item.ideaId));
  const touched = (idea) => Math.max(idea.updatedAt, idea.revisitedAt || 0);
  const [idea] = list
    .filter((entry) => REVISIT.statuses.includes(entry.status) && !reminded.has(entry.id) && now - touched(entry) >= REVISIT.idleMs)
    .sort((a, b) => touched(a) - touched(b));

  return idea ? { ...describeIdea(idea), days: Math.floor((now - idea.updatedAt) / DAY_MS) } : null;
}

function forgottenFor(store, chatId, userId, now = Date.now()) {
  return store.view((data) => forgottenIdea(data, scopeKey(chatId, userId), now));
}

function markRevisitedFor(store, chatId, userId, id, now = Date.now()) {
  return store.change((data) => {
    const idea = (data.ideas[scopeKey(chatId, userId)] || []).find((entry) => entry.id === id);

    if (!idea) {
      return fail("not_found", { id });
    }

    idea.revisitedAt = now;
    return ok({ id });
  });
}

function setStatusFor(store, chatId, userId, id, status, now = Date.now()) {
  return store.change((data) => updateIdea(data, scopeKey(chatId, userId), id, { status }, false, now));
}

// The chat id of a "<chatId>:<userId>" scope when it belongs to `userId`, or null. Chat ids may be negative (groups).
function chatOfScope(scope, userId) {
  const split = scope.lastIndexOf(":");

  return split > 0 && scope.slice(split + 1) === String(userId) ? scope.slice(0, split) : null;
}

// Every idea of one person, in all chats, for /export: { [chatId]: [idea, …] }, or undefined when there is none.
function exportFor(store, userId) {
  return store.view((data) => {
    const chats = {};

    for (const [scope, list] of Object.entries(data.ideas)) {
      const chatId = chatOfScope(scope, userId);

      if (chatId !== null && list.length) {
        chats[chatId] = list.slice().sort((a, b) => b.updatedAt - a.updatedAt).map(describeIdea);
      }
    }

    return Object.keys(chats).length ? chats : undefined;
  });
}

// What goes into the prompt without a tool call: how many ideas there are and the latest titles.
function digestFor(store, chatId, userId, limit = IDEA_LIMITS.promptTitles) {
  return store.view((data) => {
    const list = data.ideas[scopeKey(chatId, userId)] || [];

    return {
      total: list.length,
      titles: list.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit).map((idea) => idea.title)
    };
  });
}

module.exports = {
  IDEA_LIMITS,
  IDEA_STATUSES,
  STATUS_ICONS,
  ID_PATTERN,
  scopeKey,
  normalizeId,
  titleKey,
  describeIdea,
  cleanTags,
  findSimilar,
  addIdea,
  updateIdea,
  historyOf,
  revertIdea,
  historyFor,
  revertFor,
  listIdeas,
  listFor,
  getFor,
  removeIdeaFor,
  removeFor,
  clearFor,
  countsFor,
  forgottenFor,
  markRevisitedFor,
  setStatusFor,
  chatOfScope,
  exportFor,
  digestFor
};
