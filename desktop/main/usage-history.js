const files = require("../../src/platform/files");

// What the models cost, day by day. src/services/usage.js counts only today; here its number of each day is kept.
// Numbers only: no texts.

const KEEP_DAYS = 90;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function createUsageHistory(filename) {
  let days = {};

  try {
    const saved = JSON.parse(files.readText(filename)).days;

    days = Object.fromEntries(Object.entries(saved).filter(([day, entry]) => DAY.test(day) && Number.isFinite(entry?.tokens)));
  } catch {
    // The first start, or a damaged file: a history of numbers starts again.
  }

  return {
    list: () => Object.entries(days).map(([day, entry]) => ({ day, ...entry })).sort((a, b) => b.day.localeCompare(a.day)),
    // `snapshot` is usageMeter.snapshot(): it already holds the whole day, so it replaces the entry.
    record({ day, requests, totalTokens, cost, byModel }) {
      if (!requests || (days[day] && days[day].requests >= requests)) return;

      days[day] = { requests, tokens: totalTokens, cost, byModel };
      days = Object.fromEntries(Object.entries(days).sort(([a], [b]) => b.localeCompare(a)).slice(0, KEEP_DAYS));
      files.writeFileAtomic(filename, JSON.stringify({ version: 1, days }));
    }
  };
}

module.exports = { createUsageHistory };
