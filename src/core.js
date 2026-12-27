// The one way into the shared core for an application that is not the Telegram bot (desktop/). Everything reachable from
// here works without Telegram, a database or environment variables; what only Node can do lives in src/platform/.
// tests/unit/core-boundary.test.js walks these imports and fails when something else gets in.
//
// An application calls require("./config").configure(values) before it loads this file: the stores open their files once.

module.exports = {
  config: require("./config"),
  logger: require("./utils/logger"),
  errors: require("./utils/errors"),
  redact: require("./utils/redact").redact,
  localParts: require("./utils/time").localParts,
  sanitizeInline: require("./utils/text").sanitizeInline,
  parseArgs: require("./companion/args").parseArgs,
  looksCredential: require("./companion/secrets").looksCredential,

  engine: require("./companion/engine"),
  persona: require("./companion/persona"),
  memory: require("./services/memory"),
  openrouter: require("./services/openrouter"),
  usage: require("./services/usage"),
  store: require("./companion/store"),
  deferred: require("./companion/deferred"),
  tools: require("./companion/tools"),
  lifecycle: require("./lifecycle"),
  session: require("./session"),
  reminders: require("./companion/reminders"),
  transfer: require("./transfer"),
  rng: require("./companion/rules").systemRng,

  bank: require("./ideas/bank"),
  cards: require("./ideas/cards"),
  requests: require("./ideas/requests"),
  catalog: require("./ideas/catalog"),
  spark: require("./ideas/spark"),
  sparkCode: require("./ideas/code"),
  history: require("./ideas/recent").sparkHistory,
  modes: require("./ideas/modes"),
  profile: require("./ideas/profile"),
  present: require("./ideas/present"),
  local: require("./ideas/local"),
  word: require("./ideas/word"),

  labTexts: require("./lab/texts"),
  LabService: require("./lab/service").LabService
};
