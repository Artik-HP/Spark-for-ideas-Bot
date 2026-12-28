const { app, dialog } = require("electron");
const fs = require("fs");
const path = require("path");
const { AppError } = require("./errors");

// Files are chosen in the dialogs of Windows and read or written here: the window neither names nor learns a path.
// `testFile` stands in for the person's choice in smoke.js, only in a run from the sources.

const MAX_BYTES = 40 * 1024 * 1024;

function createDialogs({ files, parent, testFile }) {
  // The chosen file between "here is what it holds" and "yes, add it".
  let chosen = null;

  // `unavailable` are the parts of the data that could not be read and are not in the file.
  async function save({ name, content, unavailable = [] }) {
    const extension = path.extname(name).slice(1);
    const { filePath } = testFile
      ? { filePath: testFile }
      : await dialog.showSaveDialog(parent(), { defaultPath: path.join(app.getPath("documents"), name), filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });

    if (!filePath) return { saved: false };

    try {
      fs.writeFileSync(filePath, content);
    } catch {
      throw new AppError("NOT_WRITTEN", "Файл не записался: проверь, что папка доступна и на диске есть место.");
    }

    return { saved: true, name: path.basename(filePath), unavailable };
  }

  return {
    "file.save": {
      spec: { what: { type: "enum", values: ["data", "bank"], required: true } },
      run: async ({ what }) => save(await files[what]())
    },
    "file.text": {
      spec: { text: { type: "custom", required: true, parse: (raw) => (typeof raw === "string" && raw && raw.length <= 200000 ? { ok: true, value: raw } : { ok: false, error: "text" }) } },
      run: ({ text }) => save({ name: "Идеи.md", content: text })
    },
    "file.tool": {
      spec: { id: { type: "string", max: 24, required: true } },
      run: ({ id }) => save(files.tool({ id }))
    },
    // Says what the file would add; nothing is added yet.
    "file.open": {
      spec: {},
      async run() {
        const { filePaths } = testFile
          ? { filePaths: [testFile] }
          : await dialog.showOpenDialog(parent(), { properties: ["openFile"], filters: [{ name: "Выгрузка бота или приложения", extensions: ["json"] }] });

        chosen = null;
        if (!filePaths[0]) return { chosen: false };

        let content;

        try {
          if (fs.statSync(filePaths[0]).size > MAX_BYTES) throw new Error("TOO_LARGE");
          content = fs.readFileSync(filePaths[0], "utf8");
        } catch {
          throw new AppError("NOT_READ", "Файл не прочитался или слишком большой.");
        }

        const report = files.import(content);

        chosen = content;
        return { chosen: true, name: path.basename(filePaths[0]), report };
      }
    },
    "file.import": {
      spec: {},
      run() {
        if (chosen === null) throw new AppError("NO_FILE", "Сначала выбери файл.");

        const content = chosen;

        chosen = null;
        return { report: files.import(content, { apply: true }) };
      }
    }
  };
}

module.exports = { createDialogs };
