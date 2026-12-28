// Who the running request works for, and whether that person may still go on. The core asks here and knows nothing about
// passwords: the bot plugs in its sessions (src/services/auth.js), an application for one person leaves the defaults.

const SINGLE_PERSON = {
  // Throws AUTH_REQUIRED when the session behind the running task has ended.
  checkContext: () => {},
  // The id of the person, or null outside of any session.
  contextUserId: () => null,
  isOwner: () => false,
  // Whether the time zone of the settings is the person's own. The bot's is that of the bot's owner.
  ownTimeZone: () => false,
  // How the requests are signed in the person's OpenRouter account, and where the model is told it is.
  client: () => ({ title: "AI Telegram Bot", place: "Telegram" })
};

// What a session may leave out.
const OPTIONAL = new Set(["ownTimeZone", "client"]);

let current = SINGLE_PERSON;

function provideSession(session) {
  for (const name of Object.keys(SINGLE_PERSON)) {
    if (typeof session?.[name] !== "function" && !OPTIONAL.has(name)) {
      throw new Error(`SESSION_${name}`);
    }
  }

  current = { ...SINGLE_PERSON, ...session };
}

module.exports = {
  provideSession,
  sessionProvided: () => current !== SINGLE_PERSON,
  checkContext: () => current.checkContext(),
  contextUserId: () => current.contextUserId(),
  isOwner: (id) => current.isOwner(id),
  ownTimeZone: () => current.ownTimeZone(),
  client: () => current.client()
};
