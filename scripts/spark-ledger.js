// Gives every new catalog value and technique a permanent id for the spark codes: appends what is missing to the END of
// the lists in src/ideas/ledger.json. It never removes or reorders: ids are what old codes point at.
//
//   npm run spark:ledger

const fs = require("fs");
const path = require("path");
const { TECHNIQUES } = require("../src/ideas/catalog");
const { LIVE_POOLS, LEDGER } = require("../src/ideas/code");

const FILE = path.join(__dirname, "..", "src", "ideas", "ledger.json");

function extendLedger(ledger, pools, techniques) {
  const added = [];
  const next = { ...ledger, pools: {}, techniques: [...ledger.techniques] };

  for (const [name, list] of Object.entries(ledger.pools)) {
    next.pools[name] = [...list];
  }

  for (const [name, values] of Object.entries(pools)) {
    const list = next.pools[name] || (next.pools[name] = []);

    for (const value of values) {
      if (!list.includes(value)) {
        list.push(value);
        added.push(`${name}: ${value}`);
      }
    }
  }

  for (const { id } of techniques) {
    if (!next.techniques.includes(id)) {
      next.techniques.push(id);
      added.push(`technique: ${id}`);
    }
  }

  return { ledger: next, added };
}

if (require.main === module) {
  const { ledger, added } = extendLedger(LEDGER, LIVE_POOLS, TECHNIQUES);

  fs.writeFileSync(FILE, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  process.stdout.write(`Добавлено в реестр: ${added.length}\n`);
}

module.exports = { extendLedger };
