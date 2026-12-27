// Draws icon.ico from the mark of the application (the same star as in the window). Run it after changing the mark:
// npx electron assets/make-icon.js
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#1b1a2e"/>' +
  '<path fill="#ffc233" d="M32 10l5.500 16.500L54 32l-16.500 5.500L32 54l-5.500-16.500L10 32l16.500-5.500z"/><circle cx="48" cy="16" r="3.500" fill="#ffc233"/></svg>';
const draw = `(async () => {
  const image = new Image();
  image.src = "data:image/svg+xml," + encodeURIComponent(${JSON.stringify(SVG)});
  await image.decode();
  return ${JSON.stringify(SIZES)}.map((size) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    canvas.getContext("2d").drawImage(image, 0, 0, size, size);
    return canvas.toDataURL("image/png").split(",")[1];
  });
})()`;

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false });

  await window.loadURL("about:blank");
  const images = (await window.webContents.executeJavaScript(draw)).map((data) => Buffer.from(data, "base64"));
  const head = Buffer.alloc(6 + 16 * images.length);
  let offset = head.length;

  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  images.forEach((image, index) => {
    const at = 6 + 16 * index;

    head.writeUInt8(SIZES[index] % 256, at);
    head.writeUInt8(SIZES[index] % 256, at + 1);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(image.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += image.length;
  });
  fs.writeFileSync(path.join(__dirname, "icon.ico"), Buffer.concat([head, ...images]));
  app.quit();
});
