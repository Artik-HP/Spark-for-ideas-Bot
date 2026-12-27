const logger = require("../utils/logger");

// Late writes of small working state (the last spark of a chat, today's AI usage) into the companion store. Such state
// changes with every message, and a store.change() copies and syncs the whole file, so changes are collected and
// written together a little later: a crash loses at most the last moments, a normal stop loses nothing
// (src/bot.js calls flush). A failed write is logged and never reaches the person: the state itself is in memory.

const DELAY_MS = 1500;

function createDeferredWriter({ store, delayMs = DELAY_MS, warn = (...args) => logger.warn(...args) }) {
  const pending = new Map();
  let timer = null;

  // Writes what is waiting. Returns false when the write failed.
  function flush() {
    clearTimeout(timer);
    timer = null;

    if (!pending.size) {
      return true;
    }

    const writers = [...pending.values()];

    pending.clear();

    try {
      store.change((data) => {
        for (const write of writers) {
          write(data);
        }

        return { ok: true };
      });
      return true;
    } catch (error) {
      warn("Working state was not saved:", error);
      return false;
    }
  }

  // `write(data)` puts the current state into its own section of the store. It is read at the time of the write, so a
  // later schedule under the same name replaces an earlier one.
  function schedule(name, write) {
    pending.set(name, write);

    if (!timer) {
      timer = setTimeout(flush, delayMs);
      timer.unref();
    }
  }

  return { schedule, flush };
}

module.exports = { createDeferredWriter };
