// The actions of the desktop application in plain Node: the real core and stores in a temporary folder, a fake
// OpenRouter, and a "cipher" that only turns the text around (the real one is Electron's safeStorage). `answer(event)` is
// what the window says to a notification.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { FakeOpenRouter, TEST_OPENROUTER_KEY } = require("./fakeOpenRouter");
const { loadFresh } = require("./freshModules");

const DESKTOP = path.join(__dirname, "..", "..", "desktop") + path.sep;
const flip = (text) => [...text].reverse().join("");

function createCipher({ available = true } = {}) {
  return {
    available: async () => available,
    encrypt: async (text) => Buffer.from(flip(text)),
    decrypt: async (bytes) => flip(bytes.toString())
  };
}

async function startApp({ dataDir, key = TEST_OPENROUTER_KEY, cipher = createCipher(), timeZone = "Europe/Kyiv", or, answer = () => undefined } = {}) {
  const openRouter = or || await new FakeOpenRouter().start();
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), "aibot-desktop-"));
  const notified = [];

  // A new process: the core and the modules of the application are loaded again.
  loadFresh("config");
  for (const name of Object.keys(require.cache)) {
    if (name.startsWith(DESKTOP)) delete require.cache[name];
  }

  const { createApp } = require("../../desktop/main/app-api");
  const { createDispatcher } = require("../../desktop/main/ipc");
  const app = await createApp({
    dataDir: dir, cipher, timeZone, baseUrl: openRouter.baseUrl, version: "test", coreVersion: "1.2.3",
    notify: (event) => {
      notified.push(event);
      return answer(event);
    }
  }).catch(async (error) => {
    if (!or) await openRouter.stop();
    throw error;
  });
  const dispatch = createDispatcher(app.actions);

  require("../../src/utils/logger").configure({ LOG_LEVEL: "silent" });

  // The value of a successful action; a refusal is thrown with its code.
  const call = async (name, args) => {
    const result = await dispatch(name, args);

    if (!result.ok) throw Object.assign(new Error(result.error.message), result.error);
    return structuredClone(result.value);
  };

  if (key) await call("key.set", { key });

  return {
    app, call, dispatch, dir, notified, or: openRouter,
    async stop({ keep = false } = {}) {
      app.close();
      if (!keep) {
        await openRouter.stop();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  };
}

module.exports = { TEST_OPENROUTER_KEY, createCipher, startApp };
