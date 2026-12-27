const { getStore } = require("../companion/store");
const logger = require("../utils/logger");
const { SPARK_SHAPES, shapeOf } = require("./spark");
const { tagsOf } = require("./tags");
const { FRAMES, PRESETS, SKILLS_CHARS, cleanFrame, describeFrame, frameForModel, frameTags, parseFrame } = require("./frames");

// What the bot knows about a person in a chat, for the sparks drawn for them:
//  - frame: what they said about themselves (/frame): time, budget, platform, format, skills. Always applied.
//  - taste: what they liked and disliked (👍 👎, 💾, "Развей", "🔁"), as scores of tags, shapes and single values.
// Both are one more layer over the same shape table and pools the modes use (modes.js), never a table of their own.
// It lives in the companion store under "<chatId>:<userId>", like saved ideas. Never applied to a spark with an
// explicit seed, on the website or in /challenge: those must be the same for everybody.

const LIMITS = { scopes: 5000, score: 5, values: 100, skillsChars: SKILLS_CHARS, threshold: 2 };

// Every fifth spark ignores the taste (not the frame), so that the generator cannot lock itself into one style.
// A counter and not a dice roll: the share is exact, and the number of rng calls never depends on the profile.
const EXPLORE_EVERY = 5;

// A neutral value is in its pool this many times; the profile adds or removes one copy. That bounds its influence:
// a favourite is at most 1.5 times likelier than usual, a disliked one half as likely, and nothing disappears.
const NEUTRAL_COPIES = 2;

const SIGNALS = { like: 1, dislike: -1, save: 1, develop: 1, reroll: -1 };

const TAG_NAMES = {
  цифра: "цифровое", руками: "руками", даром: "без денег", затраты: "с размахом", быстро: "быстрое", долго: "долгое",
  вместе: "вместе с людьми", одному: "в одиночку", игра: "игра", забота: "забота", дело: "дело и деньги"
};

const emptyTaste = () => ({ tags: {}, shapes: {}, values: {}, signals: 0 });

// Draws per person since the start, for the exploration share only: losing it on a restart changes nothing. Shared by
// the card and the model's idea_spark, so that both count as one stream of sparks.
const sharedDraws = new Map();

const keyOf = (chatId, userId) => `${chatId}:${userId}`;
const clamp = (score) => Math.max(-LIMITS.score, Math.min(LIMITS.score, score));

function read(data, key) {
  const saved = data.profiles?.[key];

  return { frame: cleanFrame(saved?.frame), taste: { ...emptyTaste(), ...(saved?.taste || {}) } };
}

// A taste from a file: numbers only, known tags and shapes only. The file may have been edited by hand.
function cleanTaste(raw) {
  const scores = (group, allowed) => Object.fromEntries(Object.entries(group && typeof group === "object" ? group : {})
    .filter(([name, score]) => allowed(name) && Number.isInteger(score) && score !== 0)
    .slice(0, LIMITS.values)
    .map(([name, score]) => [name, clamp(score)]));

  return {
    tags: scores(raw?.tags, (name) => Object.hasOwn(TAG_NAMES, name)),
    shapes: scores(raw?.shapes, (name) => SPARK_SHAPES.some((shape) => shape.name === name)),
    values: scores(raw?.values, (name) => tagsOf(name).size > 0),
    signals: Number.isSafeInteger(raw?.signals) && raw.signals > 0 ? raw.signals : 0
  };
}

function write(data, key, profile) {
  if (!Object.keys(profile.frame).length && !profile.taste.signals) {
    delete data.profiles[key];
    return true;
  }

  if (!Object.hasOwn(data.profiles, key) && Object.keys(data.profiles).length >= LIMITS.scopes) {
    return false;
  }

  data.profiles[key] = profile;
  return true;
}

function add(scores, name, delta) {
  const next = clamp((scores[name] || 0) + delta);

  if (next) scores[name] = next;
  else delete scores[name];
}

function describeTaste(taste) {
  const names = (sign) => Object.entries(taste.tags)
    .filter(([, score]) => score * sign >= LIMITS.threshold)
    .sort((a, b) => (b[1] - a[1]) * sign)
    .map(([tag]) => TAG_NAMES[tag] || tag);

  return { more: names(1), less: names(-1), signals: taste.signals };
}

// The taste of a value, −1, 0 or 1. A single value counts from the first refusal ("🔁" was pressed on exactly it);
// a tag needs two signals the same way, so that one press never changes the style.
function tasteOf(value, tags, taste) {
  if ((taste.values[value] || 0) < 0) return -1;

  const settled = [...tags].map((tag) => taste.tags[tag] || 0).filter((score) => Math.abs(score) >= LIMITS.threshold);

  return Math.sign(settled.reduce((total, score) => total + score, 0));
}

function tunePool(pool, { drop, favor, taste }) {
  const allowed = pool.filter((value) => ![...tagsOf(value)].some((tag) => drop.has(tag)));
  const values = allowed.length ? allowed : pool;
  const copies = values.map((value) => {
    const tags = tagsOf(value);
    const liked = [...tags].some((tag) => favor.has(tag)) ? 1 : 0;

    return NEUTRAL_COPIES + Math.max(-1, Math.min(1, liked + (taste ? tasteOf(value, tags, taste) : 0)));
  });

  // All alike: the pool stays as it is, one copy each.
  return copies.every((count) => count === copies[0]) ? values : values.flatMap((value, index) => Array(copies[index]).fill(value));
}

function tuneWeights(weights, taste) {
  const scores = Object.entries(taste.shapes).filter(([, score]) => Math.abs(score) >= LIMITS.threshold);

  if (!scores.length) return weights;

  const liked = Object.fromEntries(scores);

  // Doubled, so that ±1 is a gentle step; a shape switched off by the mode (0) stays off, a disliked one never is.
  return Object.fromEntries(SPARK_SHAPES.map(({ name, weight }) => {
    const base = weights && Object.hasOwn(weights, name) ? weights[name] : weight;

    return [name, base > 0 ? Math.max(1, base * NEUTRAL_COPIES + Math.sign(liked[name] || 0)) : 0];
  }));
}

// `drawing` is what a mode gives (pools, weights). Without a frame and a taste it comes back untouched.
function tuneDrawing(drawing, { frame, taste }, { explore = false } = {}) {
  const { drop, favor } = frameTags(frame);
  const known = explore || !taste.signals ? null : taste;

  if (!known && !drop.size && !favor.size) return drawing;

  return {
    ...drawing,
    pools: Object.fromEntries(Object.entries(drawing.pools).map(([name, pool]) => [name, tunePool(pool, { drop, favor, taste: known })])),
    weights: known ? tuneWeights(drawing.weights, known) : drawing.weights,
    favor
  };
}

function createProfiles({ store = getStore, exploreEvery = EXPLORE_EVERY, draws = sharedDraws } = {}) {
  const get = (chatId, userId) => store().view((data) => read(data, keyOf(chatId, userId)));

  function change(chatId, userId, mutate) {
    const key = keyOf(chatId, userId);

    return store().change((data) => {
      const profile = read(data, key);

      mutate(profile);
      return write(data, key, profile) ? { ok: true, profile } : { ok: false, error: "profiles_full" };
    });
  }

  return {
    get,
    setFrame: (chatId, userId, patch) => change(chatId, userId, (profile) => {
      profile.frame = cleanFrame({ ...profile.frame, ...patch });
    }),
    clearFrame: (chatId, userId) => change(chatId, userId, (profile) => {
      profile.frame = {};
    }),
    // From a file of /export (src/transfer.js): fills only what the person has not set or taught here.
    restore: (chatId, userId, saved) => change(chatId, userId, (profile) => {
      if (!Object.keys(profile.frame).length) profile.frame = cleanFrame(saved?.frame);
      if (!profile.taste.signals) profile.taste = cleanTaste(saved?.taste);
    }),
    resetTaste: (chatId, userId) => change(chatId, userId, (profile) => {
      profile.taste = emptyTaste();
    }),
    // `ingredient` names the one that was redrawn: then only its value and tags count, not the whole spark.
    signal(chatId, userId, kind, spark, ingredient) {
      const delta = SIGNALS[kind];
      const values = ingredient ? [spark[ingredient]].filter(Boolean) : Object.values(spark);

      if (!delta || !values.length) return { ok: false, error: "nothing_to_learn" };

      return change(chatId, userId, ({ taste }) => {
        for (const tag of new Set(values.flatMap((value) => [...tagsOf(value)]))) {
          add(taste.tags, tag, delta);
        }

        if (ingredient) {
          add(taste.values, values[0], delta);
          const known = Object.keys(taste.values);
          for (const name of known.slice(0, Math.max(0, known.length - LIMITS.values))) delete taste.values[name];
        } else if (shapeOf(spark)) {
          add(taste.shapes, shapeOf(spark), delta);
        }

        taste.signals += 1;
      });
    },
    // An unreadable profile costs the person their settings for this spark, never the spark itself.
    tune(chatId, userId, drawing) {
      try {
        const profile = get(chatId, userId);

        if (!profile.taste.signals) return tuneDrawing(drawing, profile);

        const key = keyOf(chatId, userId);
        const count = (draws.get(key) || 0) + 1;

        draws.set(key, count);
        return tuneDrawing(drawing, profile, { explore: count % exploreEvery === 0 });
      } catch (error) {
        logger.error("Spark profile failed:", error);
        return drawing;
      }
    },
    lifecycleHooks: {
      // /reset forgets what was learned from the chat, like the recent sparks. The frame is the person's own setting,
      // like a saved idea: it stays until /frame сброс.
      forgetChat(chatId) {
        store().change((data) => {
          const keys = Object.keys(data.profiles).filter((name) => name.startsWith(`${chatId}:`));

          for (const key of keys) {
            write(data, key, { ...read(data, key), taste: emptyTaste() });
          }

          // Nothing to forget: no write to disk.
          return { ok: keys.length > 0 };
        });
      },
      // A logout closes the session, not the account: the data stays, as the idea bank does.
      revokeUser(userId) {
        for (const key of [...draws.keys()].filter((name) => name.endsWith(`:${userId}`))) draws.delete(key);
      },
      statusLines({ chatId, userId }) {
        const { frame, taste } = get(chatId, userId);
        const parts = describeFrame(frame);

        return [
          parts.length ? `🧩 Рамки: ${parts.join("; ")}` : null,
          taste.signals ? `👍 Вкус искр: учтено оценок ${taste.signals} (/taste)` : null
        ];
      },
      exportData({ userId }) {
        const found = store().view((data) => Object.fromEntries(Object.keys(data.profiles)
          .filter((key) => key.endsWith(`:${userId}`))
          .map((key) => [key.slice(0, key.lastIndexOf(":")), read(data, key)])));

        return Object.keys(found).length ? found : undefined;
      }
    }
  };
}

module.exports = {
  EXPLORE_EVERY,
  FRAMES,
  LIMITS,
  PRESETS,
  SIGNALS,
  TAG_NAMES,
  createProfiles,
  describeFrame,
  describeTaste,
  frameForModel,
  parseFrame,
  tuneDrawing,
  // For src/bot.js: the hooks over the bot's own store.
  lifecycleHooks: createProfiles().lifecycleHooks
};
