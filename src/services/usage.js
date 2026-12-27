const { ApiError } = require("../utils/errors");

// Token accounting for the chat requests to OpenRouter: how many requests, prompt and completion tokens (and the cost,
// when the provider reports it) the bot spent today, how much of it each person did, and optional daily limits: tokens
// and dollars for the whole bot, tokens for one person. Only numbers are kept, no texts. With the companion store on, today's numbers
// survive a restart (persistTo), otherwise they start from zero. The limits are checked before a request, so requests
// already on their way may go slightly over: a guard against a runaway loop or a flood, not an accounting system (the
// provider's dashboard is). While a limit is on, each request is written to disk at once, so that a bot crashing and
// restarting in a loop still reaches it; without a limit the write is deferred. The day is a UTC day.

const MAX_PEOPLE = 10000;

// What the person reads instead of an answer, by error code.
const AI_LIMIT_MESSAGES = {
  AI_BUDGET_EXCEEDED: "Дневной лимит запросов к ИИ на сегодня исчерпан, завтра он обнулится. Без ИИ работают /spark локально, /challenge и банк идей.",
  AI_USER_BUDGET_EXCEEDED: "Твой дневной лимит ИИ исчерпан, он обнулится в 00:00 UTC. Без ИИ работают /spark локально, /challenge и банк идей. Расход — в /status."
};

function dayOf(now) {
  return new Date(now).toISOString().slice(0, 10);
}

function emptyDay(day) {
  return { day, requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: 0, refused: 0 };
}

function finite(value) {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

// Today's numbers as they were saved, or null when they are from another day or unreadable.
function readSaved(saved, day) {
  if (!saved || typeof saved !== "object" || saved.day !== day) {
    return null;
  }

  const totals = emptyDay(day);

  for (const key of Object.keys(totals)) {
    if (key !== "day") {
      totals[key] = finite(saved[key]);
    }
  }

  const people = Object.entries(saved.people || {}).map(([id, own]) => [id, { requests: finite(own?.requests), tokens: finite(own?.tokens) }]);
  const models = Object.entries(saved.byModel || {}).map(([name, tokens]) => [name, finite(tokens)]);

  return { totals, people, models };
}

// `budget()` and `personBudget()` return the daily token limits, `costBudget()` the one in dollars (0 = no limit); functions, so the meter follows the
// config it is given. `person()` is the id of the person the current request is made for, or null; `exempt(id)` is true
// for those the personal limit does not apply to (the owner).
function createUsageMeter({ budget = () => 0, costBudget = () => 0, personBudget = () => 0, person = () => null, exempt = () => false, now = Date.now, maxPeople = MAX_PEOPLE } = {}) {
  let current = emptyDay(dayOf(now()));
  const byModel = new Map();
  const people = new Map();
  let writer = null;

  function today() {
    const day = dayOf(now());

    if (current.day !== day) {
      current = emptyDay(day);
      byModel.clear();
      people.clear();
    }

    return current;
  }

  function ownOf(id) {
    today();
    return people.get(String(id)) || { requests: 0, tokens: 0 };
  }

  const limitOf = (id) => (exempt(id) ? 0 : personBudget());

  function save(data) {
    data.usage = { ...today(), byModel: Object.fromEntries(byModel), people: Object.fromEntries(people) };
  }

  return {
    // `usage` is the provider's usage object ({ prompt_tokens, completion_tokens, total_tokens, cost }); a missing or
    // odd one still counts the request.
    record(model, usage = {}) {
      const day = today();
      const prompt = finite(usage?.prompt_tokens);
      const completion = finite(usage?.completion_tokens);
      const total = finite(usage?.total_tokens) || prompt + completion;

      day.requests += 1;
      day.promptTokens += prompt;
      day.completionTokens += completion;
      day.totalTokens += total;
      day.cost += finite(usage?.cost);

      const name = String(model || "unknown").slice(0, 120);

      byModel.set(name, (byModel.get(name) || 0) + total);

      const id = person();

      if (id !== null && (people.has(String(id)) || people.size < maxPeople)) {
        const own = ownOf(id);

        people.set(String(id), { requests: own.requests + 1, tokens: own.tokens + total });
      }

      writer?.schedule("usage", save);

      if (budget() > 0 || costBudget() > 0 || personBudget() > 0) {
        writer?.flush();
      }
    },
    // Continues today's count of the previous run and keeps it on disk from now on.
    persistTo({ store, writer: target }) {
      writer = target;

      const saved = readSaved(store.view((data) => data.usage), today().day);

      if (saved && !current.requests) {
        current = saved.totals;
        saved.models.forEach(([name, tokens]) => byModel.set(name, tokens));
        saved.people.forEach(([id, own]) => people.set(id, own));
      }
    },
    // What one person spent today and their limit (0 = none).
    personal(id) {
      return { ...ownOf(id), limit: limitOf(id) };
    },
    // Throws before a request when today's tokens already reached the budget of the bot or of this person.
    assertBudget() {
      const limit = budget();
      const day = today();

      if ((limit > 0 && day.totalTokens >= limit) || (costBudget() > 0 && day.cost >= costBudget())) {
        day.refused += 1;
        throw new ApiError("Daily AI budget is spent", { code: "AI_BUDGET_EXCEEDED" });
      }

      const id = person();
      const own = id === null ? 0 : limitOf(id);

      // Nobody new fits into today's list, so this person's spending could not be counted: refused, not unlimited.
      if (own > 0 && !people.has(String(id)) && people.size >= maxPeople) {
        day.refused += 1;
        throw new ApiError("Too many people today to count their tokens", { code: "AI_BUDGET_EXCEEDED" });
      }

      if (own > 0 && ownOf(id).tokens >= own) {
        day.refused += 1;
        throw new ApiError("Daily AI token budget of this person is spent", { code: "AI_USER_BUDGET_EXCEEDED" });
      }
    },
    snapshot() {
      const day = today();
      const limit = budget();

      return {
        ...day,
        cost: Math.round(day.cost * 1e6) / 1e6,
        budget: limit,
        budgetLeft: limit > 0 ? Math.max(0, limit - day.totalTokens) : null,
        costBudget: costBudget(),
        byModel: Object.fromEntries(byModel),
        // How many, never who: this goes to /health/details.
        people: people.size
      };
    }
  };
}

// "12 345", with an ordinary space.
function grouped(value) {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+$)/g, " ");
}

// The hooks of src/lifecycle.js. A person sees their own numbers and only in the private chat; the owner also sees the
// whole bot. /reset and a logout change nothing here, otherwise the limit could be lifted by them.
function usageHooks(meter, { isOwner = () => false } = {}) {
  return {
    statusLines({ userId, isPrivate }) {
      if (!isPrivate) {
        return null;
      }

      const { requests, tokens, limit } = meter.personal(userId);
      const lines = [`ИИ сегодня: запросов ${requests}, токенов ${grouped(tokens)}${limit ? ` из ${grouped(limit)}, обнулится в 00:00 UTC` : ""}`];

      if (isOwner(userId)) {
        const all = meter.snapshot();

        lines.push(`ИИ сегодня у всех: запросов ${all.requests}, токенов ${grouped(all.totalTokens)}${all.budget ? ` из ${grouped(all.budget)}` : ""}` +
          `, людей ${all.people}${all.cost ? `, $${all.cost}` : ""}${all.refused ? `, отказов по лимиту ${all.refused}` : ""}`);
      }

      return lines;
    },
    exportData({ userId }) {
      const { requests, tokens } = meter.personal(userId);

      return requests ? { day: meter.snapshot().day, requests, tokens } : undefined;
    }
  };
}

module.exports = { AI_LIMIT_MESSAGES, createUsageMeter, usageHooks };
