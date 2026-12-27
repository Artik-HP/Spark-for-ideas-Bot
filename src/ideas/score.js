// Spark Engine 3: how good a combination of ingredients looks, for choosing the best of several candidates. Local and
// deterministic: no model, no network, no randomness. It does not judge the idea, only whether the ingredients pull in
// one direction (tags, src/ideas/tags.js) and whether the spark differs from the previous one.

const { OPPOSITES, tagsOf } = require("./tags");

// CANDIDATES: how many sparks of one shape are drawn to choose from, per chaos level 0..3. At "безумно" there is one:
// choosing by coherence would throw away exactly the wild mixes that level is for.
const SCORING = {
  candidates: [4, 4, 2, 1],
  opposite: -2,
  shared: 1,
  sharedCap: 2,
  crossContrast: 1,
  frame: 1,
  staleTwist: -1
};

const DEFAULT_CANDIDATES = SCORING.candidates[1];

const contradict = (a, b) => OPPOSITES.some(([x, y]) => (a.has(x) && b.has(y)) || (a.has(y) && b.has(x)));
const overlap = (a, b) => [...a].some((tag) => b.has(tag));

// `lastTwist` is the twist of the chat's previous spark, if any; `favor` is the set of tags the person's frame asks for
// (src/ideas/profile.js).
function scoreSpark(spark, { lastTwist, favor } = {}) {
  const entries = Object.entries(spark).map(([name, value]) => ({ name, tags: tagsOf(value) }));
  let score = 0;
  let shared = 0;

  for (let first = 0; first < entries.length; first += 1) {
    for (let second = first + 1; second < entries.length; second += 1) {
      const a = entries[first];
      const b = entries[second];
      const crossing = a.name === "domain" && b.name === "domain2";

      if (contradict(a.tags, b.tags)) {
        // Two areas pulling apart is the point of a crossing, not a contradiction.
        score += crossing ? 0 : SCORING.opposite;
      }

      if (crossing) {
        score += a.tags.size && b.tags.size && !overlap(a.tags, b.tags) ? SCORING.crossContrast : 0;
      } else if (overlap(a.tags, b.tags)) {
        shared += 1;
      }
    }
  }

  score += Math.min(shared, SCORING.sharedCap) * SCORING.shared;

  if (lastTwist && spark.twist && overlap(tagsOf(spark.twist), tagsOf(lastTwist))) {
    score += SCORING.staleTwist;
  }

  if (favor?.size && entries.some(({ tags }) => overlap(tags, favor))) {
    score += SCORING.frame;
  }

  return score;
}

module.exports = { SCORING, DEFAULT_CANDIDATES, scoreSpark };
