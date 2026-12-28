const files = require("../platform/files");
const { byteLength } = require("../platform/bytes");
const { randomHex } = require("../platform/crypto");
const { acquirePidLock, releasePidLock } = require("../platform/pidLock");

const COLLECTIONS = ["projects", "experiments", "tracks", "artifacts", "operations", "callbacks"];
const STATES = new Set(["planned", "running", "completed", "partial", "error", "cancelled", "unknown"]);
const id = () => randomHex(12);

function validate(data) {
  if (!data || data.version !== 1 || !data.scopes || typeof data.scopes !== "object" || Array.isArray(data.scopes) ||
      Object.keys(data.scopes).length > 1000) {
    throw new Error("LAB_STORE_FORMAT");
  }
  for (const [key, scope] of Object.entries(data.scopes)) {
    if (!/^\d+:\d+$/.test(key) || !scope || !COLLECTIONS.every((name) => Array.isArray(scope[name]))) {
      throw new Error("LAB_STORE_FORMAT");
    }
    for (const name of COLLECTIONS) {
      const max = name === "callbacks" ? 300 : name === "operations" ? 500 : 30;
      if (scope[name].length > max || scope[name].some((item) => !item || !/^[a-f0-9]{24}$/.test(item.id))) {
        throw new Error("LAB_STORE_LIMIT");
      }
    }
    if (scope.operations.some((op) => !STATES.has(op.status)) ||
        scope.experiments.some((exp) => !STATES.has(exp.status) || !Array.isArray(exp.runs) || exp.runs.length !== 2) ||
        scope.tracks.some((track) => !Array.isArray(track.attempts) || track.attempts.length > 100)) {
      throw new Error("LAB_STORE_FORMAT");
    }
  }
  return data;
}

function scopeKey(ctx) {
  const key = `${ctx.chatId}:${ctx.userId}`;
  if (!/^\d+:\d+$/.test(key) || String(ctx.chatId) !== String(ctx.userId)) {
    throw new Error("LAB_PRIVATE_ONLY");
  }
  return key;
}

class LabStore {
  constructor(filename, maxBytes = 10 * 1024 * 1024) {
    this.filename = filename;
    this.maxBytes = maxBytes;
    this.token = id();
    this.data = null;
    this.locked = false;
  }

  acquire() {
    if (this.locked) return;
    files.makeParent(this.filename);
    acquirePidLock(`${this.filename}.lock`, this.token);
    this.locked = true;
  }

  readFile(filename) {
    if (files.size(filename) > this.maxBytes) throw new Error("LAB_STORE_SIZE");
    return validate(JSON.parse(files.readText(filename)));
  }

  open() {
    if (this.closed) throw new Error("LAB_STORE_CLOSED");
    if (this.data) return;
    this.acquire();
    try {
      this.data = this.readFile(this.filename);
    } catch (error) {
      if (error.code === "ENOENT" && !files.exists(`${this.filename}.bak`)) {
        this.data = { version: 1, scopes: {} };
      } else if (error.code && error.code !== "ENOENT") {
        // Another program holds the file: it is not a damaged one.
        throw error;
      } else {
        // Keep the original intact if there is no verified recovery source.
        const recovered = this.readFile(`${this.filename}.bak`);
        if (files.exists(this.filename)) files.copy(this.filename, `${this.filename}.corrupt-${id()}`);
        this.publish(recovered, false);
        this.data = recovered;
      }
    }
    // An interrupted network request must never be replayed automatically.
    const recovered = structuredClone(this.data);
    let changed = false;
    for (const scope of Object.values(recovered.scopes)) {
      for (const op of scope.operations) {
        if (op.status === "running") { op.status = "unknown"; changed = true; }
      }
      for (const exp of scope.experiments) {
        for (const run of exp.runs) {
          if (run.status === "running") { run.status = "unknown"; changed = true; }
        }
        if (exp.status === "running") {
          exp.status = exp.runs.some((run) => run.status === "completed") ? "partial" : "unknown";
          changed = true;
        }
      }
    }
    if (changed) { this.publish(recovered); this.data = recovered; }
  }

  publish(data, backup = true) {
    validate(data);
    const json = JSON.stringify(data);
    if (byteLength(json) > this.maxBytes) throw new Error("LAB_STORE_SIZE");
    const temp = `${this.filename}.${this.token}.tmp`;
    try {
      files.writeDurable(temp, json);
      if (backup && files.exists(this.filename)) {
        this.readFile(this.filename);
        files.retryIO(() => files.copy(this.filename, `${this.filename}.bak.tmp`));
        files.retryIO(() => files.rename(`${this.filename}.bak.tmp`, `${this.filename}.bak`));
      }
      files.retryIO(() => files.rename(temp, this.filename));
    } finally {
      files.retryIO(() => files.remove(temp));
    }
  }

  read(ctx) {
    this.open();
    return structuredClone(this.data.scopes[scopeKey(ctx)] || this.empty());
  }

  empty() {
    return Object.fromEntries(COLLECTIONS.map((name) => [name, []]));
  }

  change(ctx, mutate) {
    this.open();
    const next = structuredClone(this.data);
    const key = scopeKey(ctx);
    const scope = next.scopes[key] ||= this.empty();
    const now = Date.now();
    scope.callbacks = scope.callbacks.filter((cb) => cb.expires > now).slice(-250);
    scope.operations = scope.operations.filter((op) => now - op.at < 7 * 86400000).slice(-499);
    const result = mutate(scope);
    this.publish(next);
    this.data = next;
    return structuredClone(result);
  }

  // `final`: the process is leaving. An answer that comes later must not open the file again; its request stays
  // "running" on the disk and is read as "unknown" next time.
  close({ final = false } = {}) {
    this.closed = final;
    if (this.locked) {
      releasePidLock(`${this.filename}.lock`, this.token);
      this.locked = false;
    }
    this.data = null;
  }

  scrubBackup() {
    this.open();
    this.publish(this.data);
  }
}

module.exports = { LabStore, scopeKey, id, validate };
