const crypto = require("crypto");
const { SPARK_POOLS, MODE_POOLS, TECHNIQUES } = require("./catalog");
const { INGREDIENTS, INGREDIENT_POOLS } = require("./spark");
const LEDGER = require("./ledger.json");

// A spark as a short code, so that a spark rolled on the website can be continued in Telegram (/spark <код>,
// t.me/bot?start=spark_<код>), and later in the desktop and phone apps. All codes use [0-9A-Za-z_-], which Telegram
// accepts in a start parameter.
//
// Spark Engine 3 (codes v3, 12 characters: "3", nine of body, two of check). The code stores the permanent ids of the
// values, not their places in today's pools. Ids live in the ledger (src/ideas/ledger.json): one list per pool, in id
// order, ONLY EVER APPENDED TO. A value added to the catalog gets the next id; a value removed from the catalog stays in
// the ledger (it is no longer drawn, but old codes still show it). So growing the catalog never changes what a code
// means, and the code's length never changes either: the body has a fixed number of bits per slot.
//
// Body layout, from the high bits: which ingredients are present (8 bits, one per INGREDIENTS entry), four slots of
// 9 bits with the ids of the present ingredients in card order (0 = empty slot), the technique's place in the ledger
// (6 bits) and 4 spare bits that must be zero. 54 bits, nine base-64 characters. Limits: 511 values per pool, 64
// techniques, four ingredients per spark (tests/unit/spark-code.test.js holds the catalog to them).
//
// Codes v2 (11 characters, AI_BOT 1.2) are still read: they are indexes into the 1.2 catalog, and the 1.2 catalog is a
// prefix of the ledger (its sizes are in ledger.snapshots.v2), so the very same check and the very same spark come out.
// Codes v1.1 (8 characters) are refused as outdated, as before. A code is never read as a different spark.

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";

// Which mode pools extend which base pool. Their values have ids in the ledger list of the base pool.
const CODE_EXTRAS = {
  domains: ["techDomains", "businessDomains", "petDomains", "contentDomains"],
  constraints: ["techConstraints", "contentConstraints"],
  twists: ["wildTwists", "businessTwists", "contentTwists"],
  audiences: ["businessAudiences"]
};

// Every value the catalog can draw today, per ledger pool. Each must have an id (the catalog test checks it).
const LIVE_POOLS = Object.fromEntries(Object.entries(SPARK_POOLS).map(([name, list]) => [
  name,
  [...new Set([...list, ...(CODE_EXTRAS[name] || []).flatMap((extra) => MODE_POOLS[extra])])]
]));

// The id ledger: the pool lists a code indexes (exported under its old name for the tests and the benchmark).
const CODE_POOLS = LEDGER.pools;

const V3_PREFIX = "3";
const SLOTS = 4;
const SLOT_BITS = 9n;
const MASK_BITS = 8n;
const TECHNIQUE_BITS = 6n;
const SPARE_BITS = 4n;
const BODY_LENGTH = 9;
const MAX_IDS = (1 << Number(SLOT_BITS)) - 1;
const MAX_TECHNIQUES = 1 << Number(TECHNIQUE_BITS);

const SPARK_CODE_PATTERN = new RegExp(`^${V3_PREFIX}[A-Za-z0-9_-]{${BODY_LENGTH + 2}}$`);
const V2_CODE_PATTERN = /^[0-9][A-Za-z0-9_-]{10}$/;
// The eight-character codes of the first catalog (four ingredients): recognised only to say "от прежней версии".
const LEGACY_CODE_PATTERN = /^[0-9][A-Za-z0-9_-]{7}$/;

const INVALID = { ok: false, error: "spark_code_invalid" };
const OUTDATED = { ok: false, error: "spark_code_outdated" };

// True for anything that is meant as a spark code, of any version: such an argument is never read as a topic.
function looksLikeSparkCode(text) {
  return SPARK_CODE_PATTERN.test(text) || V2_CODE_PATTERN.test(text) || LEGACY_CODE_PATTERN.test(text);
}

function techniqueById(id, techniques = TECHNIQUES) {
  return techniques.find((technique) => technique.id === id) || null;
}

function toBase64(value, length) {
  let body = "";

  for (let position = 0; position < length; position += 1) {
    body = ALPHABET[Number(value % 64n)] + body;
    value /= 64n;
  }

  return value ? null : body;
}

function fromBase64(body) {
  let value = 0n;

  for (const char of body) {
    value = value * 64n + BigInt(ALPHABET.indexOf(char));
  }

  return value;
}

function checkOf(salt, body) {
  const hash = crypto.createHash("sha256").update(`${salt}:${body}`).digest();
  const bits = (hash[0] << 4) | (hash[1] >> 4);

  return ALPHABET[bits >> 6] + ALPHABET[bits & 63];
}

// ---------------------------------------------------------------- v3

function encodeSpark(spark, technique, { ledger = LEDGER } = {}) {
  const present = INGREDIENTS.filter((name) => Object.hasOwn(spark, name));

  if (present.length > SLOTS) {
    throw new Error("SPARK_CODE_TOO_LARGE");
  }

  const ids = present.map((name) => {
    const id = (ledger.pools[INGREDIENT_POOLS[name]] || []).indexOf(spark[name]) + 1;

    if (id < 1) {
      throw new Error("SPARK_CODE_UNKNOWN_VALUE");
    }

    return id;
  });
  const techniqueIndex = ledger.techniques.indexOf(technique?.id);

  if (techniqueIndex < 0) {
    throw new Error("SPARK_CODE_UNKNOWN_VALUE");
  }

  if (ids.some((id) => id > MAX_IDS) || techniqueIndex >= MAX_TECHNIQUES) {
    throw new Error("SPARK_CODE_TOO_LARGE");
  }

  let value = INGREDIENTS.reduce((mask, name, bit) => (present.includes(name) ? mask | (1n << BigInt(bit)) : mask), 0n);

  for (let slot = 0; slot < SLOTS; slot += 1) {
    value = (value << SLOT_BITS) | BigInt(ids[slot] || 0);
  }

  value = ((value << TECHNIQUE_BITS) | BigInt(techniqueIndex)) << SPARE_BITS;

  const body = toBase64(value, BODY_LENGTH);

  return `${V3_PREFIX}${body}${checkOf("spark-v3", body)}`;
}

function decodeV3(code, { ledger = LEDGER, techniques = TECHNIQUES } = {}) {
  const body = code.slice(1, 1 + BODY_LENGTH);

  if (code.slice(1 + BODY_LENGTH) !== checkOf("spark-v3", body)) {
    return INVALID;
  }

  let value = fromBase64(body);

  if (value & ((1n << SPARE_BITS) - 1n)) {
    return INVALID;
  }

  value >>= SPARE_BITS;

  const techniqueIndex = Number(value & ((1n << TECHNIQUE_BITS) - 1n));
  const slots = [];

  value >>= TECHNIQUE_BITS;

  for (let slot = 0; slot < SLOTS; slot += 1) {
    slots.unshift(Number(value & ((1n << SLOT_BITS) - 1n)));
    value >>= SLOT_BITS;
  }

  const mask = Number(value & ((1n << MASK_BITS) - 1n));
  const present = INGREDIENTS.filter((name, bit) => mask & (1 << bit));

  if (mask >> INGREDIENTS.length || !present.includes("domain") || present.length < 2 || present.length > SLOTS) {
    return INVALID;
  }

  const spark = {};

  for (const [slot, id] of slots.entries()) {
    const name = present[slot];

    if (!name) {
      if (id) {
        return INVALID;
      }

      continue;
    }

    const value = ledger.pools[INGREDIENT_POOLS[name]]?.[id - 1];

    // An id past the end of the ledger comes from a newer catalog than this bot knows: refused, never guessed.
    if (!id || value === undefined) {
      return INVALID;
    }

    spark[name] = value;
  }

  const technique = techniqueById(ledger.techniques[techniqueIndex], techniques);

  return technique ? { ok: true, spark, technique } : INVALID;
}

// ---------------------------------------------------------------- v2 (AI_BOT 1.2), read-only

// The 1.2 catalog as it was: the first `size` values of each ledger pool, the first techniques of the ledger.
const V2_POOLS = Object.fromEntries(Object.entries(LEDGER.snapshots.v2.pools).map(([name, size]) => [name, LEDGER.pools[name].slice(0, size)]));
const V2_TECHNIQUE_IDS = LEDGER.techniques.slice(0, LEDGER.snapshots.v2.techniques);

// Mixed radix: one digit per ingredient (pool size + 1, because 0 means "absent") and one for the technique.
function v2Radixes(pools, techniqueCount) {
  return [...INGREDIENTS.map((name) => (pools[INGREDIENT_POOLS[name]] || []).length + 1), techniqueCount];
}

function v2BodyLength(pools, techniqueCount) {
  const combinations = v2Radixes(pools, techniqueCount).reduce((product, size) => product * BigInt(size), 1n);
  let length = 1;

  while (64n ** BigInt(length) < combinations) {
    length += 1;
  }

  return length;
}

function v2Fingerprint(pools, techniqueIds) {
  const catalog = { pools: INGREDIENTS.map((name) => pools[INGREDIENT_POOLS[name]] || []), techniques: techniqueIds };

  return crypto.createHash("sha256").update(JSON.stringify(catalog)).digest("hex");
}

const V2_BODY_LENGTH = v2BodyLength(V2_POOLS, V2_TECHNIQUE_IDS.length);
const V2_PRINT = v2Fingerprint(V2_POOLS, V2_TECHNIQUE_IDS);
const V2_VERSION = String(parseInt(V2_PRINT.slice(0, 2), 16) % 10);

// Builds a v2 code from raw indexes (1-based for ingredients, 0 for absent). Kept for the tests only: the bot no longer
// hands out v2 codes, it only reads them.
function encodeLegacyV2(indexes, techniqueIndex) {
  const sizes = v2Radixes(V2_POOLS, V2_TECHNIQUE_IDS.length);
  let value = 0n;

  for (const [position, digit] of [...indexes, techniqueIndex].entries()) {
    value = value * BigInt(sizes[position]) + BigInt(digit);
  }

  const body = toBase64(value, V2_BODY_LENGTH);

  if (body === null) {
    throw new Error("SPARK_CODE_TOO_LARGE");
  }

  return `${V2_VERSION}${body}${checkOf(V2_PRINT, body)}`;
}

function decodeV2(code, { techniques = TECHNIQUES } = {}) {
  const body = code.slice(1, 1 + V2_BODY_LENGTH);

  if (code[0] !== V2_VERSION) {
    return OUTDATED;
  }

  if (code.slice(1 + V2_BODY_LENGTH) !== checkOf(V2_PRINT, body)) {
    return INVALID;
  }

  let value = fromBase64(body);
  const sizes = v2Radixes(V2_POOLS, V2_TECHNIQUE_IDS.length);
  const digits = [];

  for (let position = sizes.length - 1; position >= 0; position -= 1) {
    digits.unshift(Number(value % BigInt(sizes[position])));
    value /= BigInt(sizes[position]);
  }

  if (value) {
    return INVALID;
  }

  const techniqueIndex = digits.pop();
  const spark = {};

  for (const [position, name] of INGREDIENTS.entries()) {
    if (digits[position]) {
      spark[name] = V2_POOLS[INGREDIENT_POOLS[name]][digits[position] - 1];
    }
  }

  const technique = techniqueById(V2_TECHNIQUE_IDS[techniqueIndex], techniques);

  if (!spark.domain || Object.keys(spark).length < 2 || !technique) {
    return INVALID;
  }

  return { ok: true, spark, technique };
}

// ---------------------------------------------------------------- any version

// { ok: true, spark, technique } or { ok: false, error: "spark_code_invalid" | "spark_code_outdated" }. Checked:
// the format, the version, the check, the ranges, an area present and two to four ingredients.
function decodeSpark(code, options = {}) {
  if (typeof code !== "string") {
    return INVALID;
  }

  if (SPARK_CODE_PATTERN.test(code)) {
    return decodeV3(code, options);
  }

  if (V2_CODE_PATTERN.test(code)) {
    return decodeV2(code, options);
  }

  return LEGACY_CODE_PATTERN.test(code) ? OUTDATED : INVALID;
}

module.exports = {
  BODY_LENGTH,
  CODE_EXTRAS,
  CODE_POOLS,
  LIVE_POOLS,
  LEDGER,
  MAX_IDS,
  MAX_TECHNIQUES,
  SPARK_CODE_PATTERN,
  V2_BODY_LENGTH,
  looksLikeSparkCode,
  encodeSpark,
  encodeLegacyV2,
  decodeSpark
};
