// Who the running request works for, and whether that person may still go on. The core asks here and knows nothing about
// passwords: the bot plugs in its sessions (src/services/auth.js), an application for one person leaves the defaults.

const SINGLE_PERSON = {
  // Throws AUTH_REQUIRED when the session behind the running task has ended.
  checkContext: () => {},
  // The id of the person, or null outside of any session.
  contextUserId: () => null,
  isOwner: () => false
};

let current = SINGLE_PERSON;

function provideSession(session) {
  for (const name of Object.keys(SINGLE_PERSON)) {
    if (typeof session?.[name] !== "function") {
      throw new Error(`SESSION_${name}`);
    }
  }

  current = session;
}

module.exports = {
  provideSession,
  sessionProvided: () => current !== SINGLE_PERSON,
  checkContext: () => current.checkContext(),
  contextUserId: () => current.contextUserId(),
  isOwner: (id) => current.isOwner(id)
};
