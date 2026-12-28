const fs = require("fs");
const path = require("path");

// Files for the stores of the core. A missing file is reported as an error with the code ENOENT.

const RETRYABLE = new Set(["EPERM", "EACCES", "EBUSY"]);
const sleeper = new Int32Array(new SharedArrayBuffer(4));

// Antivirus scanners and indexers on Windows can hold a file for a few milliseconds.
// Only filesystem calls are retried, never the code that produced the data.
function retryIO(action) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return action();
    } catch (error) {
      if (attempt >= 5 || !RETRYABLE.has(error.code)) {
        throw error;
      }

      Atomics.wait(sleeper, 0, 0, 5 * (attempt + 1));
    }
  }
}

// Writes next to the target and renames into place, so a crash leaves either the old or the new file.
// The previous file is copied to `<filename>.bak` first, unless `canBackup(filename)` says it is damaged.
function writeFileAtomic(filename, text, { canBackup = () => true } = {}) {
  const temp = `${filename}.${process.pid}.tmp`;

  try {
    writeDurable(temp, text);

    if (fs.existsSync(filename) && canBackup(filename)) {
      retryIO(() => fs.copyFileSync(filename, `${filename}.bak`));
    }

    retryIO(() => fs.renameSync(temp, filename));
  } finally {
    retryIO(() => fs.rmSync(temp, { force: true }));
  }
}

let sequence = 0;

// A name next to `filename` that no other write uses.
function tempName(filename) {
  sequence += 1;
  return `${filename}.${process.pid}.${Date.now()}.${sequence}.tmp`;
}

// Written and pushed to the disk before returning.
function writeDurable(filename, text) {
  const fd = fs.openSync(filename, "w", 0o600);

  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// Runs `task` when the process has nothing left to do; returns a function that cancels it.
function beforeExit(task) {
  process.once("beforeExit", task);
  return () => process.removeListener("beforeExit", task);
}

module.exports = {
  exists: (filename) => fs.existsSync(filename),
  size: (filename) => fs.statSync(filename).size,
  readText: (filename) => retryIO(() => fs.readFileSync(filename, "utf8")),
  writeText: (filename, text) => fs.writeFileSync(filename, text, "utf8"),
  rename: (from, to) => fs.renameSync(from, to),
  copy: (from, to) => fs.copyFileSync(from, to),
  remove: (filename) => fs.rmSync(filename, { force: true }),
  makeParent: (filename) => fs.mkdirSync(path.dirname(filename), { recursive: true }),
  // The same without blocking.
  later: {
    makeParent: (filename) => fs.promises.mkdir(path.dirname(filename), { recursive: true }),
    writeText: (filename, text) => fs.promises.writeFile(filename, text, "utf8"),
    copy: (from, to) => fs.promises.copyFile(from, to),
    remove: (filename) => fs.promises.rm(filename, { force: true })
  },
  beforeExit,
  tempName,
  writeDurable,
  retryIO,
  writeFileAtomic
};
