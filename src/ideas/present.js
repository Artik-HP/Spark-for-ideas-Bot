const { parseArgs } = require("../companion/args");
const { looksCredential } = require("../companion/secrets");
const logger = require("../utils/logger");
const { sanitizeInline } = require("../utils/text");
const bank = require("./bank");

// "ideas_present": the model hands its ideas over as data, and the code writes the reply and the buttons under it.
// So "💾 2" saves exactly what is on the screen without asking (and paying) the model again, and the numbering never
// depends on the model's obedience. A model without functions still writes 1️⃣ 2️⃣ 3️⃣ itself (src/handlers/actions.js).

const { IDEA_LIMITS } = bank;
const MAX_PRESENTED = 10;

// Wider than the bank's own limits: a slightly long idea is shown whole and only its saved copy is cut. Refusing it
// would cost one more paid round.
const SHOWN = { title: 120, pitch: 1000, why: 300, step: 300, note: 600 };

const KEYCAP = `${String.fromCodePoint(0xfe0f)}${String.fromCodePoint(0x20e3)}`;
const keycap = (number) => (number === 10 ? String.fromCodePoint(0x1f51f) : `${number}${KEYCAP}`);

// The introduction may quote the card of a spark, so its line breaks are kept; everything else is one line.
const LINES = {
  type: "custom",
  parse(raw) {
    if (typeof raw !== "string") return { ok: false, error: "intro and question must be strings" };

    const lines = raw.split("\n").map((line) => sanitizeInline(line, SHOWN.note)).filter(Boolean);

    return { ok: true, value: Array.from(lines.join("\n")).slice(0, SHOWN.note).join("") };
  }
};

const IDEA_SPEC = {
  title: { type: "string", min: 2, max: SHOWN.title, required: true },
  pitch: { type: "string", min: 5, max: SHOWN.pitch, required: true },
  why: { type: "string", min: 2, max: SHOWN.why },
  first_step: { type: "string", min: 2, max: SHOWN.step },
  tags: { type: "list", maxItems: IDEA_LIMITS.tags, item: { type: "string", min: 1, max: IDEA_LIMITS.tagChars } }
};

const PRESENT_SPEC = {
  intro: LINES,
  ideas: { type: "list", minItems: 1, maxItems: MAX_PRESENTED, required: true, item: { type: "object" } },
  question: LINES
};

const PRESENT_DEFINITION = {
  type: "function",
  function: {
    name: "ideas_present",
    description: "Show the person a list of new ideas. The bot writes the numbered reply and the buttons (develop, save) itself, so do not repeat the ideas as text afterwards. Use it whenever you offer new ideas; answer with plain text when you develop, compare or rate an idea.",
    parameters: {
      type: "object",
      properties: {
        intro: { type: "string", description: "Optional: a line or two before the ideas (what the spark gave, which technique you took)" },
        ideas: {
          type: "array",
          minItems: 1,
          maxItems: MAX_PRESENTED,
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: `Short name, up to ${IDEA_LIMITS.titleChars} characters, without a number` },
              pitch: { type: "string", description: `The idea in one or two sentences, up to ${IDEA_LIMITS.pitchChars} characters` },
              why: { type: "string", description: "What makes it unusual or who needs it, one phrase" },
              first_step: { type: "string", description: `The first step for 15 minutes, up to ${IDEA_LIMITS.nextChars} characters` },
              tags: { type: "array", items: { type: "string" }, maxItems: IDEA_LIMITS.tags, description: "Up to 5 short tags, used when the idea is saved" }
            },
            required: ["title", "pitch", "first_step"]
          }
        },
        question: { type: "string", description: "Optional: a short closing question" }
      },
      required: ["ideas"]
    }
  }
};

// Several calls in one round (one per technique) make one reply: blocks collect in ctx.presented, and the engine
// starts a new collection when a later round presents again.
function ideasPresent(args, ctx) {
  const parsed = parseArgs(args, PRESENT_SPEC);

  if (!parsed.ok) {
    return { ok: false, error: "invalid_arguments", detail: parsed.error };
  }

  const ideas = [];

  for (const [index, raw] of parsed.value.ideas.entries()) {
    const idea = parseArgs(raw, IDEA_SPEC);

    if (!idea.ok) {
      return { ok: false, error: "invalid_arguments", detail: `ideas[${index}]: ${idea.error}` };
    }

    ideas.push(idea.value);
  }

  ctx.presented ||= [];
  const shown = ctx.presented.reduce((total, block) => total + block.ideas.length, 0);

  if (shown + ideas.length > MAX_PRESENTED) {
    return { ok: false, error: "too_many_presented", max: MAX_PRESENTED };
  }

  ctx.presented.push({ intro: parsed.value.intro, ideas: withSimilar(ideas, ctx), question: parsed.value.question });
  return { ok: true, shown: ideas.length };
}

// Marks the ideas the person already has something like. The bank being unreadable is no reason to hide the ideas.
function withSimilar(ideas, ctx) {
  try {
    return ctx.store.view((data) => ideas.map((idea) => {
      const similar = bank.findSimilar(data, bank.scopeKey(ctx.chatId, ctx.userId), idea);

      return similar ? { ...idea, similar } : idea;
    }));
  } catch (error) {
    logger.error("Idea bank unavailable:", error);
    return ideas;
  }
}

function renderPresented(blocks) {
  let number = 0;

  return blocks.flatMap(({ intro, ideas, question }) => [
    intro,
    ...ideas.map(({ title, pitch, why, first_step: step, similar }) => {
      number += 1;
      return [
        `${keycap(number)} ${title}`,
        pitch,
        why ? `Чем цепляет: ${why}` : null,
        step ? `Первый шаг: ${step}` : null,
        similar ? `Похоже на твою идею ${similar.id} «${similar.title}»: её можно развить, /evolve ${similar.id}` : null
      ].filter(Boolean).join("\n");
    }),
    question
  ]).filter(Boolean).join("\n\n");
}

const LIST_MARK = /[\d#•*\-–—]/;
const DETAIL_LINE = /^(?:чем цепляет|первый шаг)\s*:/;
const bare = (line) => line.toLowerCase().replace(/^[^\p{L}]+/u, "");

// What the model wrote besides the ideas it has already shown with ideas_present. A line is a repeat when it is a list
// item with a title, carries the text of an idea, or says next to nothing except titles; "Вот идеи:" above a repeat
// goes with it. A sentence that merely mentions an idea stays.
function withoutRepeats(text, blocks) {
  const ideas = blocks.flatMap((block) => block.ideas);
  const titles = ideas.map(({ title }) => title.toLowerCase());
  const bodies = ideas.flatMap(({ pitch, why, first_step: step }) => [pitch, why, step]).filter(Boolean).map((part) => part.toLowerCase());
  const kept = [];
  let repeated = false;

  for (const line of text.split("\n")) {
    const lower = line.toLowerCase();
    const start = bare(line);
    const mark = lower.slice(0, lower.length - start.length);
    const named = titles.filter((title) => lower.includes(title));
    const words = named.reduce((rest, title) => rest.replaceAll(title, " "), lower).match(/\p{L}{3,}/gu) || [];
    const isRepeat = (named.length > 0 && words.length <= 3)
      || (LIST_MARK.test(mark) && titles.some((title) => start.startsWith(bare(title))))
      || bodies.some((body) => lower.includes(body))
      || (repeated && DETAIL_LINE.test(start));

    if (!isRepeat) {
      kept.push(line);
      continue;
    }

    repeated = true;

    while (kept.length && (!kept.at(-1).trim() || kept.at(-1).trim().endsWith(":"))) {
      kept.pop();
    }

    kept.push("");
  }

  return { repeated, rest: kept.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

const cut = (text, max) => {
  const chars = Array.from(text || "");

  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};

// The idea as the bank keeps it (bank.addIdea), or null when it carries something that is never saved.
function toBankIdea({ title, pitch, first_step: step = "", tags = [] }) {
  if (looksCredential([title, pitch, step, ...tags].join(" "))) {
    return null;
  }

  return {
    title: cut(title, IDEA_LIMITS.titleChars),
    pitch: cut(pitch, IDEA_LIMITS.pitchChars),
    next: cut(step, IDEA_LIMITS.nextChars),
    tags: bank.cleanTags(tags)
  };
}

module.exports = {
  MAX_PRESENTED,
  PRESENT_DEFINITION,
  ideasPresent,
  keycap,
  renderPresented,
  toBankIdea,
  withoutRepeats
};
