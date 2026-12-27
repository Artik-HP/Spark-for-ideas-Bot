const { searchText } = require("./text");

// The one search rule of the idea bank and the saved facts. No services and no dictionaries: a word of the query is
// looked for in three steps, from sure to doubtful.
//   1. The word itself (or its stem, for words longer than five letters) is a part of the text: "кофейни" → "кофейня".
//   2. The same root with another ending: "ёлка" → "ёлки", "ёлочная". Only whole words are compared here.
//   3. A typo: a word with a missing, extra, wrong or swapped letter. It is tried only for a word that steps 1 and 2 found nowhere,
//      so a correctly spelled query never gets lookalikes mixed in, and the answer says which words were guessed.

const WORD = /[\p{L}\p{N}]{2,}/gu;
const LETTERS_ONLY = /^\p{L}+$/u;
const MIN_ROOT = 3;
const ENDING = /[аеиоуыэюяйь]{1,2}$/;
// Adjectives made of nouns in "-ка": "ёлочная" and "ёлка", "сказочный" and "сказка".
const NOUN_ADJECTIVE = /[ое]чн(?:ый|ий|ая|ое|ые|ого|ой|ому|ых|ым|ыми|ую|ом)$/;
const STRENGTH = { exact: 3, root: 2, typo: 1 };

function wordsOf(text) {
  return searchText(text).match(WORD) || [];
}

function stemOf(word) {
  return word.length > 5 ? word.slice(0, -2) : word;
}

function rootOf(word) {
  const base = NOUN_ADJECTIVE.test(word) ? word.replace(NOUN_ADJECTIVE, "к") : word.replace(ENDING, "");

  return base.length >= MIN_ROOT ? base : word;
}

// How many slips a word of this length may have. Short words and anything with digits must be exact: "кот" and "код",
// "2025" and "2026" are different things, not typos.
function allowedTypos(word) {
  if (word.length < 4 || !LETTERS_ONLY.test(word)) {
    return 0;
  }

  return word.length < 8 ? 1 : 2;
}

// Whether `a` becomes `b` in at most `limit` slips: a letter missing, extra, wrong, or two neighbours swapped. With
// `prefix` it is enough that `b` begins so, whatever its ending is.
function withinTypos(a, b, limit, { prefix = false } = {}) {
  if (a.length - b.length > limit || (!prefix && b.length - a.length > limit)) {
    return false;
  }

  let before = [];
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);

  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];

    for (let j = 1; j <= b.length; j += 1) {
      const change = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      const swap = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? before[j - 2] + 1 : Infinity;

      row.push(Math.min(change, previous[j] + 1, row[j - 1] + 1, swap));
    }

    if (Math.min(...row) > limit) {
      return false;
    }

    [before, previous] = [previous, row];
  }

  return (prefix ? Math.min(...previous) : previous[b.length]) <= limit;
}

// People rarely miss the first letter, and holding on to it keeps "лист" away from "мост". A long word is compared by
// its stem with any ending ("велосепед" → "велосипедов"); a short one as a whole, or "план" would be "плавание".
function looksLike(word, other) {
  return word[0] === other[0] && withinTypos(stemOf(word), word.length > 5 ? other : stemOf(other), allowedTypos(word), { prefix: word.length > 5 });
}

// Ranks `items` by the query: more of its words first, then surer matches, then the order `items` came in (so the
// caller sorts them by date beforehand). Items without a match are left out. `guessed` lists the words of the query
// that were found only as typos. A query without words finds nothing to rank by: `ranked` is null.
function rankByQuery(items, textOf, query) {
  const words = [...new Set(wordsOf(query))];

  if (!words.length) {
    return { ranked: null, guessed: [] };
  }

  const entries = items.map((item) => {
    const text = searchText(textOf(item));

    return { item, text, words: [...new Set(wordsOf(text))], hits: 0, strength: 0 };
  });
  const guessed = [];
  const mark = (matches, strength) => {
    const found = entries.filter(matches);

    for (const entry of found) {
      entry.hits += 1;
      entry.strength += strength;
    }

    return found.length > 0;
  };

  for (const word of words) {
    const [stem, root] = [stemOf(word), rootOf(word)];
    const exact = (entry) => entry.text.includes(stem);
    const sameRoot = (entry) => !exact(entry) && entry.words.some((other) => rootOf(other) === root);
    // Both steps always run: one idea may hold the word itself and another one its other form.
    const known = [mark(exact, STRENGTH.exact), mark(sameRoot, STRENGTH.root)].some(Boolean);

    if (!known && allowedTypos(word) && mark((entry) => entry.words.some((other) => looksLike(word, other)), STRENGTH.typo)) {
      guessed.push(word);
    }
  }

  return {
    ranked: entries.filter((entry) => entry.hits).sort((a, b) => b.hits - a.hits || b.strength - a.strength).map((entry) => entry.item),
    guessed
  };
}

module.exports = { rankByQuery, rootOf, withinTypos };
