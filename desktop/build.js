// Puts the application together in dist/: the main process with the shared core in one file, the preload script and the
// files of the window. Electron and the installer take only dist/, so nothing from node_modules is shipped.
const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");
const { FILES } = require("../src/platform/texts");

const DIST = path.join(__dirname, "dist");
const texts = Object.fromEntries(Object.entries(FILES).map(([name, file]) => [name, fs.readFileSync(file, "utf8")]));

// The prompts travel inside the bundle: next to one file there is no src/ideas/prompt.md.
const embedTexts = {
  name: "embed-texts",
  setup(build) {
    build.onLoad({ filter: /[\\/]platform[\\/]texts\.js$/ }, () => ({
      contents: `const TEXTS = ${JSON.stringify(texts)};\nmodule.exports = { FILES: {}, promptText: (name) => (Object.hasOwn(TEXTS, name) ? TEXTS[name] : null) };`
    }));
  }
};

async function build() {
  fs.rmSync(DIST, { recursive: true, force: true });

  const options = { bundle: true, platform: "node", format: "cjs", target: "node24", external: ["electron"], charset: "utf8", legalComments: "none", logLevel: "warning" };

  await esbuild.build({ ...options, entryPoints: [path.join(__dirname, "main", "main.js")], outfile: path.join(DIST, "main.js"), plugins: [embedTexts] });
  await esbuild.build({ ...options, entryPoints: [path.join(__dirname, "main", "preload.js")], outfile: path.join(DIST, "preload.js") });
  fs.copyFileSync(path.join(__dirname, "assets", "icon.ico"), path.join(DIST, "icon.ico"));
  fs.cpSync(path.join(__dirname, "ui"), path.join(DIST, "ui"), { recursive: true });
}

build().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
