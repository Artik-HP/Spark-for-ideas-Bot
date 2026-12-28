const fs = require("fs");

const PROCESS_STARTED_AT = Date.now() - process.uptime() * 1000;

// A claim file written before this process started cannot belong to it, even if the PID is the same. That is exactly
// what a restart in a container leaves behind (the bot is PID 1 every time), and a PID check alone would call it "alive".
function predatesThisProcess(file) {
  try {
    return fs.statSync(file).mtimeMs < PROCESS_STARTED_AT - 1000;
  } catch {
    return false;
  }
}

// One lock file with the PID of its owner. A lock left by a dead process is taken over, a live or unverifiable one is not.
function acquirePidLock(lock, token) {
  const create = () => {
    const fd = fs.openSync(lock, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token })); }
    finally { fs.closeSync(fd); }
  };
  try { create(); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    // Serialise stale-owner recovery. Never remove a live or unverifiable owner's claim.
    const guard = `${lock}.recovery`;
    let fd;
    try {
      try { fd = fs.openSync(guard, "wx", 0o600); }
      catch (guardError) {
        // A recovery interrupted by a crash leaves its guard behind; one older than this process is not in progress.
        if (guardError.code !== "EEXIST" || !predatesThisProcess(guard)) throw guardError;
        fs.unlinkSync(guard);
        fd = fs.openSync(guard, "wx", 0o600);
      }
      const owner = JSON.parse(fs.readFileSync(lock, "utf8"));
      if (!Number.isInteger(owner.pid) || owner.pid <= 0) throw new Error("LAB_STORE_LOCKED", { cause: error });
      const reusedPid = owner.pid === process.pid && predatesThisProcess(lock);
      if (!reusedPid) {
        try { process.kill(owner.pid, 0); throw new Error("LAB_STORE_LOCKED", { cause: error }); }
        catch (probe) { if (probe.code !== "ESRCH") throw probe; }
      }
      fs.unlinkSync(lock);
      create();
    } catch (error) {
      throw new Error("LAB_STORE_LOCKED", { cause: error });
    } finally {
      if (fd !== undefined) { fs.closeSync(fd); fs.unlinkSync(guard); }
    }
  }
}

function releasePidLock(lock, token) {
  if (JSON.parse(fs.readFileSync(lock, "utf8")).token === token) fs.unlinkSync(lock);
}

module.exports = { acquirePidLock, releasePidLock };
