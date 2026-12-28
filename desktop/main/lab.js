const { randomUUID } = require("crypto");
const { AppError, describeFailure } = require("./errors");

// The lab of the bot (src/lab/service.js) as actions of the window. The bot leads through it by messages and keeps the
// step of a talk; here every action names the object it works on, and an idea becomes a project before anything else.

const ID = { type: "custom", required: true, parse: (raw) => (/^[a-f0-9]{24}$/.test(raw) ? { ok: true, value: raw } : { ok: false, error: "id" }) };
const FORM = "Модель ответила не по форме, поэтому результат не сохранён. Попробуй ещё раз или выбери для лаборатории модель сильнее.";
// What one request of the lab takes (src/lab/service.js).
const REQUEST_CHARS = 8000;
const FORM_ERRORS = new Set(["LAB_INVALID_DATA", "LAB_INVALID_HTML", "LAB_INVALID_REVIEW"]);

// The bot speaks of its buttons and commands; what differs in the window has its own sentence.
const OWN_TEXTS = {
  LAB_BUSY: "Лаборатория ещё занята прошлым запросом. Подожди немного.",
  LAB_NOT_FOUND: "Этого в лаборатории уже нет.",
  LAB_INCOMPLETE_REPLY: "Ответ модели оборвался, поэтому результат не сохранён. Попробуй ещё раз или опиши задачу короче.",
  LAB_UNSUPPORTED_CODE: "Модель написала код с сетью или запуском команд. Такой я не беру: попробуй описать задачу иначе.",
  LAB_STORE_LOCKED: "Файл лаборатории занят другой программой.",
  LAB_STORE_SIZE: "Лаборатория заполнена. Удали ненужные проекты и инструменты.",
  LAB_STORE_LIMIT: "Больше не поместится: в лаборатории до 30 объектов каждого вида и до 100 ответов на курс. Удали ненужные."
};

function createLab({ core, me, text, running, requireKey, perform, ideaOf, decode, saveToBank }) {
  const { labTexts } = core;
  const ctx = { chatId: me, userId: me };
  // The three ideas on the screen: they are kept only when the person takes one.
  let drafts = [];

  const service = new core.LabService({
    // A cancelled request cannot be recalled, but nobody waits for it: the lab is free at once.
    complete(...args) {
      requireKey();

      const task = running.getStore();
      const cancelled = new Promise((resolve, reject) => {
        if (task) {
          task.onCancel = () => {
            service.cancel(ctx);
            reject(new AppError("CANCELLED", "Ответ отменён."));
          };
        }
      });

      cancelled.catch(() => {});
      return Promise.race([core.openrouter.requestLabCompletion(...args), cancelled]);
    }
  });

  function explain(error) {
    const reason = error?.message;

    if (error instanceof AppError) return error;
    if (FORM_ERRORS.has(reason) || error instanceof SyntaxError) return new AppError("BAD_REPLY", FORM);
    if (/^LAB_[A-Z_]+$/.test(reason)) return new AppError(reason, OWN_TEXTS[reason] || labTexts.LAB_ERRORS[reason] || "Лаборатория не смогла это сделать.");
    return error;
  }

  const guarded = (work) => {
    try {
      return work();
    } catch (error) {
      throw explain(error);
    }
  };
  // One paid action at a time, together with the chat: the same cancel button and the same daily limits.
  const paid = (work) => perform(async () => {
    try {
      return await work(randomUUID());
    } catch (error) {
      throw explain(error);
    }
  });
  const paidWithKey = (work) => paid((event) => {
    requireKey();
    return work(event);
  });

  // An experiment keeps the failures of its variants, so the daily limit is asked before it is saved.
  const compared = (work) => paidWithKey((event) => {
    core.openrouter.usageMeter.assertBudget();
    return work(event);
  });
  const variantProblem = (error) => {
    const [, status] = error.match(/^HTTP (\d{3})$/) || [];

    return status ? describeFailure({ status: Number(status) }).message : error;
  };

  // ---------------------------------------------------------------- what the window sees

  const describeTool = ({ id, kind, filename, instructions, examples, validation, projectId, code }) => ({ id, kind, name: filename, instructions, examples, validation, projectId, lines: code.split("\n").length });
  const toolTitle = (tool, projects) => projects.find(({ id }) => id === tool.projectId)?.title || tool.instructions.split("\n")[0].slice(0, 80);

  function describeProject(id) {
    const project = service.get(ctx, "projects", id);

    return { ...project, planText: project.plan ? labTexts.formatPlan(project.plan) : "", tools: service.data(ctx).artifacts.filter(({ projectId }) => projectId === id).map(describeTool) };
  }

  function describeTrack(id) {
    const { track, lesson, plan } = service.lesson(ctx, id);
    const step = track.current;
    const solved = track.solved.includes(step);

    return {
      id, language: track.language, level: track.level, goal: track.goal, plan, step, solved,
      finished: track.solved.length === plan.length,
      done: track.solved.length,
      lesson: { title: lesson.title, explanation: lesson.explanation, task: lesson.task },
      hint: track.hints.includes(step) || solved ? lesson.hint : "",
      // The answer reaches the window only after the person has asked for it.
      solution: track.shown.includes(step) ? lesson.answer : "",
      attempts: track.attempts.filter(({ lessonId }) => lessonId === lesson.id).slice(-5).map(({ answer, status, explanation, recommendations, method }) => ({ answer, status, explanation, recommendations, method }))
    };
  }

  const describeExperiment = ({ id, spec, status, runs }) => ({ id, spec, status, runs: runs.map(({ status: state, text: reply = "", error = "", elapsedMs = null, model = "", usage = {}, checks = {} }) => ({ status: state, text: reply, error: variantProblem(error), elapsedMs, model, cost: usage.cost ?? null, tokens: usage.total_tokens ?? null, checks })) });

  function describeLab() {
    const { projects, experiments, tracks, artifacts } = service.data(ctx);
    const newest = (list) => [...list].reverse();

    return {
      projects: newest(projects).map(({ id, title, plan }) => ({ id, title, planned: Boolean(plan), tools: artifacts.filter(({ projectId }) => projectId === id).length })),
      experiments: newest(experiments).map(({ id, spec, status }) => ({ id, title: spec.task, status })),
      tracks: newest(tracks).map(({ id, language, level, goal, solved }) => ({ id, language, level, goal, done: solved.length })),
      tools: newest(artifacts).map((tool) => ({ ...describeTool(tool), title: toolTitle(tool, projects) }))
    };
  }

  async function think(request, event) {
    drafts = (await service.ideas(ctx, event, request)).map((idea) => ({ idea, projectId: null }));
    return { ideas: drafts.map(({ idea }) => idea) };
  }

  const PLAN_REQUESTS = { first: () => "План первой версии", critique: () => labTexts.CRITIQUE_REQUEST, refine: (wish) => wish };
  const actions = {
    "lab.list": { spec: {}, run: describeLab },
    "lab.ideas": { spec: { text: { ...text(4000), required: true } }, run: ({ text: request }) => paidWithKey((event) => think(request, event)) },
    "lab.fromBank": { spec: { id: { type: "string", max: 20, required: true } }, run({ id }) {
      const request = labTexts.bankIdeaRequest(ideaOf(id));

      return paidWithKey((event) => think(request, event));
    } },
    "lab.fromSpark": { spec: { code: { type: "string", max: 80, required: true } }, run({ code }) {
      const { spark, technique } = decode(code);
      const request = labTexts.sparkRequest(`${core.spark.formatSpark(spark)}\n${core.spark.formatTechnique(technique)}`);

      return paidWithKey((event) => think(request, event));
    } },
    // One of the ideas on the screen becomes a project; pressing twice makes no copy.
    "lab.take": { spec: { index: { type: "int", min: 0, max: 2, required: true } }, run({ index }) {
      const draft = drafts[index];

      if (!draft) throw explain(new Error("LAB_NOT_FOUND"));
      if (!service.data(ctx).projects.some(({ id }) => id === draft.projectId)) draft.projectId = service.saveProject(ctx, draft.idea).id;
      return describeProject(draft.projectId);
    } },
    "lab.project": { spec: { id: ID }, run: ({ id }) => describeProject(id) },
    "lab.plan": {
      spec: { id: ID, kind: { type: "enum", values: Object.keys(PLAN_REQUESTS), required: true }, wish: text(2000) },
      run: ({ id, kind, wish }) => paidWithKey(async (event) => {
        if (kind === "refine" && !wish) throw new AppError("BAD_ARGUMENTS", "Напиши, что изменить в плане.");

        const { idea, plan: old } = service.get(ctx, "projects", id);
        // What is being changed is the plan on the screen, not only the idea.
        const plan = await service.plan(ctx, event, kind === "first" || !old ? idea : { ...idea, plan: old }, PLAN_REQUESTS[kind](wish));

        service.store.change(ctx, (scope) => {
          const project = scope.projects.find((item) => item.id === id);

          if (project) project.plan = plan;
        });
        return describeProject(id);
      })
    },
    "lab.toBank": { spec: { id: ID }, run({ id }) {
      const { title, pitch, tags, next } = labTexts.labIdeaForBank(service.get(ctx, "projects", id).idea);

      return saveToBank({ title, pitch, tags, first_step: next, force: true });
    } },
    "lab.tool": {
      spec: { kind: { type: "enum", values: ["html", "node"], required: true }, text: text(4000), project: { ...ID, required: false } },
      run: ({ kind, text: wish, project }) => paidWithKey(async (event) => {
        if (!wish && !project) throw new AppError("BAD_ARGUMENTS", "Опиши, что должен делать инструмент.");

        const source = project ? service.get(ctx, "projects", project) : null;
        // The words of the person go first: a plan that is too long loses its end, not them.
        const request = [wish, source ? JSON.stringify(source.plan || source.idea) : ""].filter(Boolean).join("\n\n").slice(0, REQUEST_CHARS);

        return describeTool(await service.artifact(ctx, event, { kind, request, projectId: project }));
      })
    },
    "lab.toolCode": { spec: { id: ID }, run: ({ id }) => ({ code: service.get(ctx, "artifacts", id).code }) },
    "lab.compare": {
      spec: {
        task: { ...text(2000), required: true }, input: { ...text(4000), required: true }, a: { ...text(4000), required: true }, b: { ...text(4000), required: true },
        maxChars: { type: "int", min: 1, max: 48000 }, words: { type: "list", maxItems: 10, item: { type: "string", max: 100 } }, json: { type: "bool" }
      },
      run: (spec) => compared(async (event) => describeExperiment(await service.experiment(ctx, event, service.prepareExperiment(spec))))
    },
    "lab.experiment": { spec: { id: ID }, run: ({ id }) => describeExperiment(service.get(ctx, "experiments", id)) },
    // Only the variants without a finished answer are asked again.
    "lab.retry": { spec: { id: ID }, run: ({ id }) => compared(async (event) => {
      const { spec } = service.get(ctx, "experiments", id);

      return describeExperiment(await service.experiment(ctx, event, spec, id));
    }) },
    "lab.learn": {
      spec: { language: { type: "enum", values: ["javascript", "python"], required: true }, level: { type: "enum", values: ["beginner", "basic"], required: true }, goal: { type: "string", min: 0, max: 300 } },
      run: ({ language, level, goal }) => describeTrack(service.startTrack(ctx, language, level, goal || undefined).id)
    },
    "lab.track": { spec: { id: ID }, run: ({ id }) => describeTrack(id) },
    "lab.step": { spec: { id: ID, step: { type: "enum", values: ["hint", "solution", "next"], required: true } }, run({ id, step }) {
      service.trackAction(ctx, id, step);
      return describeTrack(id);
    } },
    // A plain result is compared by code; only a piece of code goes to the model.
    "lab.answer": { spec: { id: ID, text: { ...text(8000), required: true } }, run: ({ id, text: reply }) => paid(async (event) => {
      await service.checkAnswer(ctx, event, id, reply);
      return describeTrack(id);
    }) },
    "lab.remove": {
      spec: { kind: { type: "enum", values: ["projects", "experiments", "tracks", "artifacts"], required: true }, id: ID },
      run({ kind, id }) {
        service.remove(ctx, kind, id);
        return describeLab();
      }
    }
  };

  // A failure of the lab is a sentence for every action, paid or not.
  for (const [name, action] of Object.entries(actions)) {
    actions[name] = { ...action, run: (args) => guarded(() => action.run(args)) };
  }

  return {
    actions,
    file: (id) => guarded(() => {
      const { filename, code } = service.get(ctx, "artifacts", id);

      return { name: filename, content: code };
    }),
    hooks: { exportData: () => service.exportData(ctx) },
    importData: (found, options) => guarded(() => service.importData(ctx, found, options)),
    close: () => service.close({ final: true })
  };
}

module.exports = { createLab };
