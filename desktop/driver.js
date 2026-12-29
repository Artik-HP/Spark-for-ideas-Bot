// Starts the built application the way a person does, but with an empty profile and a fake OpenRouter, and drives its
// window over the DevTools protocol. Used by smoke.js and verify.js; needs nothing besides Electron.
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { FakeOpenRouter } = require("../tests/helpers/fakeOpenRouter");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, what, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;

  for (;;) {
    const value = await check();

    if (value) return value;
    if (Date.now() > end) throw new Error(`Не дождался: ${what}`);
    await wait(50);
  }
}

// Chromium writes the port it has chosen into the profile. On Windows the file can be held open while it is being written
// (EBUSY, EPERM): then it is not known yet (null), and the caller asks again on its next round.
function readPort(profile) {
  const file = path.join(profile, "DevToolsActivePort");

  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    if (error.code === "EBUSY" || error.code === "EPERM") return null;
    throw error;
  }
}

const listPages = async (port) => (await fetch(`http://127.0.0.1:${port.split("\n")[0]}/json/list`)).json();
const pagesOf = async (profile, patience) => listPages(await until(() => readPort(profile), "порт отладки", patience));

// The program starts itself again after `act`. Nobody here is the parent of the new process: it has ended when its port
// is silent.
async function relaunched(profile, act, patience) {
  const { port: old } = await until(() => {
    const port = readPort(profile);

    return port === null ? null : { port };
  }, "порт отладки", patience);

  await act();

  const port = await until(() => {
    const now = readPort(profile);

    return now !== old && now;
  }, "перезапуск", patience);
  const ended = () => listPages(port).then(() => false, () => true);

  // Its exit code is unknown, so there is none.
  return { child: { kill: () => {} }, exited: until(ended, "выход", 120000).then(() => null) };
}

async function connect(profile, address, patience) {
  await pagesOf(profile, patience);

  const page = await until(async () => (await pagesOf(profile)).find(({ url }) => url === `app://spark/${address}`), "окно");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  const pending = new Map();
  const problems = [];
  let last = 0;

  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("Нет связи с окном"));
  });
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);

    if (message.method === "Runtime.exceptionThrown") problems.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") problems.push(`${message.params.entry.text} ${message.params.entry.url || ""}`);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };

  // A window that has closed answers nothing more: whoever waits for it is told so.
  socket.onclose = () => {
    for (const answer of pending.values()) answer({ error: { message: "Окно закрыто" } });
    pending.clear();
  };

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (socket.readyState !== WebSocket.OPEN) {
      reject(new Error("Окно закрыто"));
      return;
    }

    last += 1;
    pending.set(last, ({ result, error }) => (error ? reject(new Error(error.message)) : resolve(result)));
    socket.send(JSON.stringify({ id: last, method, params }));
  });

  await send("Runtime.enable");
  await send("Log.enable");
  return { send, problems, close: () => socket.close() };
}

// What can be done with one window: read it, press a button, type, take a picture.
function drive({ send, problems }) {
  async function run(expression) {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true });

    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }

  const visible = "const seen = (node) => node.checkVisibility();";

  return {
    problems, send, run, wait,
    until: (expression, what) => until(() => run(`${visible} return Boolean(${expression});`), what || expression),
    // Presses a visible button by the beginning of its text or of its label for screen readers.
    async press(label, within = "body") {
      const find = `[...document.querySelectorAll(${JSON.stringify(`${within} button`)})].find((node) => seen(node) && !node.disabled && [node.textContent.trim(), node.getAttribute("aria-label") || ""].some((text) => text.startsWith(${JSON.stringify(label)})))`;

      await until(() => run(`${visible} return Boolean(${find});`), `кнопка «${label}»`);
      await run(`${visible} ${find}.click();`);
    },
    type: (selector, value) => run(`${visible} const field = [...document.querySelectorAll(${JSON.stringify(selector)})].find(seen); field.focus(); field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event("input", { bubbles: true })); field.dispatchEvent(new Event("change", { bubbles: true }));`),
    text: (selector) => run(`${visible} return [...document.querySelectorAll(${JSON.stringify(selector)})].filter(seen).map((node) => node.innerText).join("\\n");`),
    async drag(from, to) {
      const mouse = (type, [x, y], buttons) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 });

      await mouse("mousePressed", from, 1);
      await mouse("mouseMoved", [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], 1);
      await mouse("mouseMoved", to, 1);
      return () => mouse("mouseReleased", to, 0);
    },
    async screenshot(file) {
      const { data } = await send("Page.captureScreenshot", { format: "png" });

      fs.writeFileSync(file, Buffer.from(data, "base64"));
    },
  };
}

// `exe` is a built program; without it the sources are started. A `second` start only knocks at the running one.
function launch({ profile, exe, args = [], env = process.env, second = false }) {
  const clean = { ...env };

  // Set by editors built on Electron: with it the binary is plain Node.
  if (!exe) delete clean.ELECTRON_RUN_AS_NODE;
  if (!second) fs.rmSync(path.join(profile, "DevToolsActivePort"), { force: true });

  const child = spawn(exe || require("electron"), [...(exe ? [] : [__dirname]), `--user-data-dir=${profile}`, ...(second ? [] : ["--remote-debugging-port=0"]), ...args], { stdio: "ignore", env: clean });
  const exited = new Promise((resolve, reject) => {
    child.once("exit", resolve);
    child.once("error", reject);
  });

  return { child, exited };
}

const newProfile = () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "spark-smoke-"));

  // The hint about the tray has been seen: a check must not raise a notification on this computer.
  fs.writeFileSync(path.join(profile, "window.json"), JSON.stringify({ trayExplained: true }));
  return profile;
};

// `running` is a process that is already there and has just been asked for its window.
async function startWindow({ profile = newProfile(), or, exe, args = [], env, running, patience } = {}) {
  const openRouter = or || await new FakeOpenRouter().start();
  // Stands in for the choice in the file dialogs of Windows.
  const file = path.join(profile, "exchange.json");
  const testing = exe ? [] : [`--openrouter-url=${openRouter.baseUrl}`, `--test-file=${file}`, "--use-fake-device-for-media-stream"];
  const { child, exited } = running || launch({ profile, exe, env, args: [...testing, ...args] });
  const connection = await connect(profile, "", patience).catch((error) => {
    child.kill();
    throw error;
  });

  const window = drive(connection);

  return {
    ...window,
    or: openRouter,
    profile,
    file,
    exited,
    // Another window of the same application, by its page.
    openPage: async (address) => drive(await connect(profile, address)),
    // Leaves like "Выход" of the tray does and waits for the process to write everything down.
    async quit() {
      connection.send("Runtime.evaluate", { expression: "window.spark.call('app.quit')" }).catch(() => {});

      const timer = setTimeout(() => child.kill(), 8000);
      const code = await exited;

      clearTimeout(timer);
      connection.close();
      return code;
    },
    async clean() {
      await openRouter.stop();
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  };
}

module.exports = { launch, newProfile, pagesOf, readPort, relaunched, startWindow, until };
