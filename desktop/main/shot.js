const { BrowserWindow, desktopCapturer, nativeImage, screen } = require("electron");
const { AppError } = require("./errors");

// A picture of a part of the screen. The screen is captured once, shown in a window over it, and the part the person
// draws goes into the chat as an attachment: nothing is sent before they press "Отправить". The whole picture stays in
// memory only until then.

// Windows needs a moment to take our own windows off the screen.
const HIDE_MS = 250;
const MIN_SIDE = 8;

const share = { type: "custom", required: true, parse: (raw) => (typeof raw === "number" && raw >= 0 && raw <= 1 ? { ok: true, value: raw } : { ok: false, error: "must be a share of the screen" }) };

// For checks: a check must not take pictures of somebody's screen.
function testImage() {
  const [width, height] = [800, 450];
  const pixels = Buffer.alloc(width * height * 4, 255);

  for (let at = 0; at < pixels.length; at += 4) pixels[at] = (at / 4) % width % 256;
  return nativeImage.createFromBitmap(pixels, { width, height });
}

function createShot({ url, webPreferences, hideWindows, showAgain, deliver, test }) {
  let busy = false;
  let image = null;
  let overlay = null;

  async function capture(display) {
    if (test) return testImage();

    const thumbnailSize = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize });
    // Windows does not always say which display a source belongs to; then their order decides. A mistake would be seen at
    // once: the person draws on the very picture that was taken.
    const source = sources.find(({ display_id: id }) => id === String(display.id)) || sources[screen.getAllDisplays().findIndex(({ id }) => id === display.id)];

    return source?.thumbnail;
  }

  function finish(result) {
    const window = overlay;

    if (!busy) return;

    busy = false;
    image = null;
    overlay = null;
    window?.destroy();
    if (result) deliver(result);
    else showAgain();
  }

  async function start() {
    if (busy) return;

    busy = true;
    const wereShown = hideWindows();

    if (wereShown) await new Promise((resolve) => setTimeout(resolve, HIDE_MS));

    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

    image = await capture(display).catch(() => null);
    if (!image || image.isEmpty()) {
      finish();
      throw new AppError("NO_SCREEN", "Windows не дала снимок экрана.");
    }

    overlay = new BrowserWindow({
      ...display.bounds, show: false, frame: false, thickFrame: false, roundedCorners: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      skipTaskbar: true, alwaysOnTop: true, enableLargerThanScreen: true, backgroundColor: "#000000", webPreferences
    });
    overlay.setAlwaysOnTop(true, "screen-saver");
    overlay.once("ready-to-show", () => {
      overlay?.show();
      // A new window is cut to the place without the taskbar, which would squeeze the picture.
      overlay?.setBounds(display.bounds);
      overlay?.focus();
    });
    overlay.on("closed", () => finish());
    overlay.loadURL(`${url}shot.html`);
  }

  return {
    start,
    actions: {
      "shot.start": { spec: {}, run: async () => {
        await start();
        return {};
      } },
      "shot.view": { spec: {}, run: () => ({ bytes: image ? new Uint8Array(image.toJPEG(92)) : null }) },
      "shot.take": { spec: { x: share, y: share, width: share, height: share }, run({ x, y, width, height }) {
        if (!image) return {};

        const size = image.getSize();
        const left = Math.min(Math.round(x * size.width), size.width - MIN_SIDE);
        const top = Math.min(Math.round(y * size.height), size.height - MIN_SIDE);
        const part = image.crop({
          x: left,
          y: top,
          width: Math.min(Math.max(MIN_SIDE, Math.round(width * size.width)), size.width - left),
          height: Math.min(Math.max(MIN_SIDE, Math.round(height * size.height)), size.height - top)
        });

        finish(new Uint8Array(part.toPNG()));
        return {};
      } },
      "shot.cancel": { spec: {}, run: () => {
        finish();
        return {};
      } }
    }
  };
}

module.exports = { createShot };
