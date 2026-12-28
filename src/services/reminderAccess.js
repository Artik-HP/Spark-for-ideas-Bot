const { accountState, getDatabase } = require("../database");
const { isUserAllowed } = require("./access");

// Whether a reminder may go out to this person now: the allow-list first, then the account database when there is one.
// Answers true, false, or null when it cannot be told (the database is down): blocking is an explicit record, so a
// person without a row is allowed.
function createAccessCheck({ allowed = isUserAllowed, database = getDatabase, now = Date.now } = {}) {
  return async (userId) => {
    if (!allowed(userId)) {
      return false;
    }

    try {
      const db = database();

      if (!db) {
        return true;
      }

      const state = accountState(await db.account(userId), now());

      return state === null || state === "active";
    } catch {
      return null;
    }
  };
}

module.exports = { createAccessCheck };
