const logger = require("../../src/utils/logger");
const { parseArgs } = require("../../src/companion/args");
const { describeFailure } = require("./errors");

// The one door between the window and the actions. The window is not trusted more than a web page: the name must be a
// known action, every argument passes its rule, and only a code and a sentence come back when something fails.
function createDispatcher(actions) {
  return async function dispatch(name, args = {}) {
    if (typeof name !== "string" || !Object.hasOwn(actions, name)) {
      return { ok: false, error: { code: "UNKNOWN_ACTION", message: "Такого действия нет." } };
    }

    const { spec, run } = actions[name];
    const parsed = parseArgs(args, spec);

    if (!parsed.ok) {
      return { ok: false, error: { code: "BAD_ARGUMENTS", message: "Не подошли данные формы.", detail: parsed.error } };
    }

    try {
      return { ok: true, value: await run(parsed.value) };
    } catch (error) {
      const failure = describeFailure(error);

      if (failure.code === "FAILED") logger.error(`Action ${name} failed:`, error);
      return { ok: false, error: failure };
    }
  };
}

module.exports = { createDispatcher };
