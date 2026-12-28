const fs = require("fs");
const path = require("path");

// The data folder while the core is closed: before it opens the files and when the person deletes everything.

// Who writes here, as the core notes it (src/platform/storageOwner.js, pidLock.js). A shutdown of Windows leaves the
// notes behind, and later their process numbers belong to other programs: the core would take one of those for a second
// copy of the application. Only for a caller that has made sure that there is no second copy.
const CLAIMS = ["chat.json.writer-lock", "chat.json.lab.json.lock", "chat.json.lab.json.lock.recovery"];

function dropOldClaims(dataDir) {
  for (const name of CLAIMS) {
    try {
      fs.rmSync(path.join(dataDir, name), { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    } catch { /* The core looks at what is left and decides by itself. */ }
  }
}

// File by file, the key first: one that another program holds must not save the others. Returns the names that are left.
function eraseData(dataDir) {
  const names = fs.existsSync(dataDir) ? fs.readdirSync(dataDir) : [];
  const left = names.sort((a, b) => (b === "key.bin") - (a === "key.bin")).filter((name) => {
    try {
      fs.rmSync(path.join(dataDir, name), { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
      return false;
    } catch {
      return true;
    }
  });

  try {
    if (!left.length) fs.rmdirSync(dataDir);
  } catch { /* A terminal may stand in it, and an empty folder holds nothing. */ }

  return left;
}

module.exports = { dropOldClaims, eraseData };
