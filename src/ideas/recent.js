const { drawSparks, techniqueById } = require("./spark");
const { decodeSpark, encodeSpark } = require("./code");
const { DOMAIN_CATEGORIES } = require("./catalog");

// What a chat was shown lately: so that the next spark does not repeat the last ones, and so that the model can redraw
// one ingredient of the last spark ("поменяй только поворот"). Bounded both in chats (the oldest is dropped) and in time
// (a chat silent for TTL_MS starts afresh).
//
// The history lives in memory. Only the last spark of a chat is also kept on disk (persistTo), so that "поменяй поворот"
// works after a restart: as its code (src/ideas/code.js), which can hold nothing but places in the catalog — no topic
// and no words of the person. It goes away with the same TTL, and at once on /reset.

const RECENT_SPARKS = 6;
const RECENT_TECHNIQUES = 5;
const MAX_CHATS = 5000;
const TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SAVED = 500;

// The code of a spark, or null when it holds a value outside the catalog: such a spark is not kept on disk.
function codeOf(spark, techniqueId) {
  try {
    return encodeSpark(spark, techniqueById(techniqueId));
  } catch {
    return null;
  }
}

function createSparkHistory({ maxChats = MAX_CHATS, ttlMs = TTL_MS, now = Date.now } = {}) {
  const chats = new Map();
  let disk = null;

  // The section of the store: { [chatId]: { code, at } }, the latest MAX_SAVED chats.
  function save(data) {
    const saved = [...chats]
      .filter(([, entry]) => entry.last && now() - entry.at < ttlMs)
      .map(([chatId, entry]) => [chatId, { code: codeOf(entry.last, entry.techniques.at(-1)), at: entry.at }])
      .filter(([, entry]) => entry.code)
      .slice(-MAX_SAVED);

    data.sparks = Object.fromEntries(saved);
  }

  // Reads the saved sparks of the previous run and keeps the section up to date from now on. Anything unreadable or
  // too old is skipped: this is a convenience, not somebody's data.
  function persistTo({ store, writer }) {
    disk = { store, writer };

    const saved = store.view((data) => data.sparks);

    if (!saved || typeof saved !== "object") {
      return;
    }

    const entries = Object.entries(saved)
      .filter(([chatId, entry]) => !chats.has(chatId) && Number.isFinite(entry?.at) && entry.at <= now() && now() - entry.at < ttlMs)
      .sort(([, a], [, b]) => a.at - b.at);

    for (const [chatId, { code, at }] of entries) {
      const decoded = decodeSpark(code);

      if (decoded.ok) {
        chats.set(chatId, { sparks: [decoded.spark], techniques: [decoded.technique.id], last: decoded.spark, at });
      }
    }
  }

  function fresh(key) {
    const entry = chats.get(key);

    if (entry && now() - entry.at < ttlMs) {
      return entry;
    }

    chats.delete(key);
    return null;
  }

  // Plain data for drawSparks: values and technique ids to avoid, and the spark a reroll would change.
  function recent(chatId) {
    const entry = fresh(String(chatId));

    return {
      values: new Set(entry ? entry.sparks.flatMap((spark) => Object.values(spark)) : []),
      techniques: new Set(entry ? entry.techniques : []),
      // Area groups of the last sparks, oldest first; areas without a group (mode pools) are left out.
      groups: entry ? entry.sparks.map((spark) => DOMAIN_CATEGORIES[spark.domain]).filter(Boolean) : [],
      lastTwist: entry?.sparks.at(-1)?.twist,
      last: entry?.last || null,
      lastTechnique: entry?.techniques.at(-1) || null
    };
  }

  // Only a single spark becomes "the last one": after three at once it is unclear which of them the person means.
  function record(chatId, sparks, technique) {
    const key = String(chatId);
    const entry = fresh(key) || { sparks: [], techniques: [] };

    // Re-inserting moves the chat to the end, so the map's first key is always the one used longest ago.
    chats.delete(key);
    chats.set(key, {
      sparks: [...entry.sparks, ...sparks].slice(-RECENT_SPARKS),
      techniques: [...entry.techniques, technique.id].slice(-RECENT_TECHNIQUES),
      last: sparks.length === 1 ? sparks[0] : null,
      at: now()
    });

    while (chats.size > maxChats) {
      chats.delete(chats.keys().next().value);
    }

    disk?.writer.schedule("sparks", save);
  }

  // One draw for a chat: what it saw lately is avoided, and what it gets is remembered.
  function draw(chatId, rng, options = {}) {
    const result = drawSparks(rng, { ...options, recent: recent(chatId) });

    if (result.ok) {
      record(chatId, result.sparks, result.technique);
    }

    return result;
  }

  return {
    recent,
    record,
    draw,
    persistTo,
    // /reset: a spark already on disk is removed there at once, not with the next late write.
    forget(chatId) {
      const key = String(chatId);

      chats.delete(key);

      if (disk?.store.view((data) => Boolean(data.sparks?.[key]))) {
        disk.writer.schedule("sparks", save);

        if (!disk.writer.flush()) {
          throw new Error("SPARK_HISTORY_NOT_CLEARED");
        }
      }
    },
    get size() {
      return chats.size;
    }
  };
}

// The one history of the running bot: the spark card of /spark and the model's idea_spark share it, so the model can
// change a spark the person saw on the card.
const sparkHistory = createSparkHistory();

// Registered in src/bot.js (src/lifecycle.js): which sparks the chat saw lately is memory of the talk as well.
const lifecycleHooks = {
  forgetChat: (chatId) => sparkHistory.forget(chatId)
};

module.exports = {
  RECENT_SPARKS,
  RECENT_TECHNIQUES,
  createSparkHistory,
  lifecycleHooks,
  sparkHistory
};
