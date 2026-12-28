const { parseArgs } = require("../companion/args");
const { sha256Hex } = require("../platform/crypto");
const { lessons } = require("./lessons");
const schema = require("./schemas");

// The lab section of an /export file brought into another lab. The file can be edited by hand, so every object passes
// the same checks as an answer of the model; what is already there (the same id) does not change.

const COLLECTIONS = ["projects", "tracks", "experiments", "artifacts"];
const PER_COLLECTION = 30;
const ID = /^[a-f0-9]{24}$/;
const RUN_STATES = ["planned", "completed", "partial", "error", "cancelled", "unknown"];

const isId = (value) => typeof value === "string" && ID.test(value);
const bad = () => { throw new Error("LAB_INVALID_DATA"); };
const object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : bad());
const oneOf = (value, values) => (values.includes(value) ? value : bad());
const optional = (value, check) => (value === null || value === undefined ? null : check(value));
const number = (value) => (Number.isFinite(value) && value >= 0 ? value : bad());
const steps = (value) => (Array.isArray(value) && value.length <= 3 && value.every((step) => [0, 1, 2].includes(step)) ? [...new Set(value)] : bad());
const many = (value, max, check) => (Array.isArray(value) && value.length <= max ? value.map((item) => check(object(item))) : bad());

function project(raw) {
  const createdAt = Date.parse(raw.createdAt);

  return { title: schema.text(raw.title, 120), idea: schema.ideaValue(object(raw.idea)), plan: optional(raw.plan, (plan) => schema.planValue(object(plan))),
    createdAt: new Date(Number.isFinite(createdAt) ? createdAt : Date.now()).toISOString() };
}

function track(raw) {
  lessons(raw.language, raw.level);
  return { language: raw.language, level: raw.level, goal: schema.text(raw.goal, 300), current: oneOf(raw.current, [0, 1, 2]),
    hints: steps(raw.hints), solved: steps(raw.solved), shown: steps(raw.shown),
    attempts: many(raw.attempts, 100, (attempt) => ({ id: isId(attempt.id) ? attempt.id : bad(), eventId: schema.text(attempt.eventId, 200),
      lessonId: schema.text(attempt.lessonId, 100), answer: schema.text(attempt.answer, 8000), status: oneOf(attempt.status, ["correct", "needs_work", "uncertain"]),
      explanation: schema.text(attempt.explanation), recommendations: schema.text(attempt.recommendations), method: oneOf(attempt.method, ["rules", "ai_review"]) })) };
}

function run(raw, criteria) {
  const text = optional(raw.text, (value) => schema.text(value, 128 * 1024));

  return { status: raw.status === "running" ? "unknown" : oneOf(raw.status, RUN_STATES),
    ...(text ? { text, checks: schema.compare(text, criteria), model: optional(raw.model, (value) => schema.text(value, 150)),
      elapsedMs: optional(raw.elapsedMs, number), usage: Object.fromEntries(Object.entries(optional(raw.usage, object) || {})
        .filter(([name, value]) => ["prompt_tokens", "completion_tokens", "total_tokens", "cost"].includes(name) && Number.isFinite(value) && value >= 0)) } : {}),
    ...(raw.error ? { error: schema.text(raw.error, 200) } : {}) };
}

function experiment(raw) {
  const { task, input, a, b, temperature, criteria = {}, model, maxTokens } = object(raw.spec);
  const checked = parseArgs(object(criteria), { maxChars: { type: "int", min: 1, max: 48000, default: null }, words: { type: "list", maxItems: 10, item: { type: "string", max: 1500 }, default: [] }, json: { type: "bool", default: false } });
  const [first, second, ...rest] = Array.isArray(raw.runs) ? raw.runs : bad();

  if (!checked.ok || rest.length) bad();

  return { status: raw.status === "running" ? "unknown" : oneOf(raw.status, RUN_STATES),
    spec: { task: schema.text(task), input: schema.text(input), a: schema.text(a), b: schema.text(b), temperature: number(temperature) <= 1 ? temperature : bad(),
      criteria: checked.value, model: schema.text(model, 150), maxTokens: number(maxTokens) },
    runs: [first, second].map((entry) => run(object(entry), checked.value)) };
}

// The name and the hash are made here: a name from the file could point outside the folder chosen by the person.
const artifactName = (id, kind) => `lab-tool-${id}.${kind === "html" ? "html" : "js"}`;

function artifact(raw, id, projects) {
  const value = schema.artifactValue(raw, raw.kind);

  return { ...value, projectId: projects.has(raw.projectId) ? raw.projectId : null, filename: artifactName(id, value.kind), contentHash: sha256Hex(value.code) };
}

// Changes `scope` (inside store.change or on a copy) and tells what happened.
function mergeLab(scope, lab) {
  const report = { added: 0, known: 0, noRoom: 0, skipped: 0 };
  const checks = { projects: project, tracks: track, experiments: experiment,
    artifacts: (raw, id) => artifact(raw, id, new Set(scope.projects.map((item) => item.id))) };

  for (const name of COLLECTIONS) {
    for (const raw of (Array.isArray(lab?.[name]) ? lab[name] : []).slice(0, 1000)) {
      let item;

      try {
        const { id } = object(raw);

        item = { id: isId(id) ? id : bad(), ...checks[name](raw, id) };
      } catch {
        report.skipped += 1;
        continue;
      }

      if (scope[name].some((entry) => entry.id === item.id)) {
        report.known += 1;
      } else if (scope[name].length >= PER_COLLECTION) {
        report.noRoom += 1;
      } else {
        scope[name].push(item);
        report.added += 1;
      }
    }
  }

  return report;
}

module.exports = { COLLECTIONS, PER_COLLECTION, artifactName, mergeLab };
