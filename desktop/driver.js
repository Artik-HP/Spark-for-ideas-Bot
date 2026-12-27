// Starts the built application the way a person does, but with an empty profile and a fake OpenRouter, and drives its
// window over the DevTools protocol. Used by smoke.js; needs nothing besides Electron.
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

async function connect(profile, address) {
  // Chromium writes the port it has chosen into the profile.
  const portFile = path.join(profile, "DevToolsActivePort");
  const port = await until(() => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0], "порт отладки");
  const page = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(({ url }) => url === `app://spark/${address}`), "окно");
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

async function startWindow({ profile = fs.mkdtempSync(path.join(os.tmpdir(), "spark-smoke-")), or } = {}) {
  const openRouter = or || await new FakeOpenRouter().start();

  fs.rmSync(path.join(profile, "DevToolsActivePort"), { force: true });

  // Stands in for the choice in the file dialogs of Windows.
  const file = path.join(profile, "exchange.json");
  const env = { ...process.env };

  // Set by editors built on Electron: with it the binary is plain Node.
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(require("electron"), [__dirname, `--user-data-dir=${profile}`, "--remote-debugging-port=0", `--openrouter-url=${openRouter.baseUrl}`, `--test-file=${file}`, "--use-fake-device-for-media-stream"], { stdio: "ignore", env });
  const exited = new Promise((resolve) => { child.once("exit", resolve); });
  const connection = await connect(profile, "").catch((error) => {
    child.kill();
    throw error;
  });

  const window = drive(connection);

  return {
    ...window,
    or: openRouter,
    profile,
    file,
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

module.exports = { startWindow, until };
