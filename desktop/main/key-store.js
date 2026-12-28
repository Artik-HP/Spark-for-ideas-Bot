const fs = require("fs");
const path = require("path");
const { retryIO } = require("../../src/platform/files");

// The OpenRouter key: encrypted by the system (`cipher`, Electron's safeStorage) in key.bin. Without encryption the key
// is kept in memory until the application closes; it is never written as plain text.
function createKeyStore({ filename, cipher }) {
  let key = "";
  let saved = false;

  return {
    async load() {
      if (!fs.existsSync(filename)) return;

      try {
        key = await cipher.decrypt(retryIO(() => fs.readFileSync(filename)));
        saved = true;
      } catch {
        // Another Windows user or a copied profile: this key cannot be read here, the person enters it again.
        key = "";
      }
    },
    value: () => key,
    // Only this reaches the window.
    describe: () => ({ set: Boolean(key), saved, tail: key ? key.slice(-4) : "" }),
    async set(value) {
      key = value;
      saved = false;

      if (!(await cipher.available())) {
        fs.rmSync(filename, { force: true });
        return;
      }

      const temp = `${filename}.tmp`;

      fs.mkdirSync(path.dirname(filename), { recursive: true });
      fs.writeFileSync(temp, await cipher.encrypt(value), { mode: 0o600 });
      fs.renameSync(temp, filename);
      saved = true;
    },
    clear() {
      fs.rmSync(filename, { force: true });
      key = "";
      saved = false;
    }
  };
}

module.exports = { createKeyStore };
