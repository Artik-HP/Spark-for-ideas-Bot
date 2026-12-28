const { cutSafely } = require("../utils/text");
const { IDEA_LIMITS } = require("../ideas/bank");

// What the lab says and asks, the same in the bot (telegram.js) and in the application (desktop/).

const LAB_ERRORS = {
  LAB_BUSY: "Уже выполняется операция. Дождись результата или нажми «Отмена».",
  LAB_CAPACITY: "Сейчас выполняются четыре AI-задачи. Попробуй позже.",
  LAB_QUOTA: "Достигнут дневной лимит генераций лаборатории (сутки UTC).",
  LAB_DUPLICATE: "Это действие уже обработано. Повторного запроса не было.",
  LAB_NOT_FOUND: "Объект не найден в твоей лаборатории.",
  LAB_CANCELLED: "Операция отменена. Отправленный провайдеру запрос мог быть оплачен.",
  LAB_REQUEST_UNKNOWN: "Результат запроса неизвестен. Провайдер мог учесть запрос. Автоматического повтора не было.",
  LAB_STORE_LOCKED: "Хранилище лаборатории занято другим процессом или требует проверки владельца.",
  LAB_LESSON_NOT_SOLVED: "Этот переход сейчас недоступен. Открой текущий урок.",
  LAB_STORE_LIMIT: "Достигнут лимит: 30 объектов каждого типа или 100 попыток на трек. Удали ненужные данные.",
  LAB_STORE_SIZE: "Хранилище заполнено. Экспортируй и удали ненужные проекты.",
  LAB_INCOMPLETE_REPLY: "Ответ модели не завершён. Готовый результат не сохранён. Новая генерация требует нового действия.",
  LAB_SPARK_FAILED: "Искра не загорелась. Опиши задачу словами или попробуй ещё раз."
};

const CRITIQUE_REQUEST = "Выяви слабые стороны и проверки гипотез, включи их в tasks и acceptance";

// A plan and tool examples as people read them; the project export keeps the JSON.
const numbered = (items) => items.map((item, index) => `${index + 1}. ${item}`).join("\n");

function formatPlan(plan) {
  return [`Вход: ${plan.input}`, `Обработка: ${plan.processing}`, `Результат: ${plan.output}`,
    `Задачи:\n${numbered(plan.tasks)}`, `Критерии приёмки:\n${numbered(plan.acceptance)}`, `Демо: ${plan.demo}`].join("\n");
}

function formatExamples(examples) {
  return examples.map((example) => `${example.input} → ${example.output}`).join("\n");
}

// A lab idea as an entry of the idea bank, without AI: the title, the gist from the problem and the result, the first
// MVP item as the next step, the tag "лаборатория". Cut to the bank's limits like any other saved idea.
function labIdeaForBank(idea) {
  return {
    title: cutSafely(idea.title, IDEA_LIMITS.titleChars).trim(),
    pitch: cutSafely(`${idea.problem} Результат: ${idea.output}`, IDEA_LIMITS.pitchChars).trim(),
    tags: ["лаборатория"],
    next: idea.mvp?.[0] ? cutSafely(idea.mvp[0], IDEA_LIMITS.nextChars).trim() : ""
  };
}

// The request for three program ideas around an idea of the bank: its title, gist and step, nothing else of the chat.
function bankIdeaRequest(idea) {
  return ["Три варианта небольшой программы вокруг идеи из моего банка идей.", `Идея: ${idea.title}`, `Суть: ${idea.pitch}`,
    idea.next_step ? `Ближайший шаг: ${idea.next_step}` : null].filter(Boolean).join("\n");
}

const sparkRequest = (card) => `Три идеи небольших программ вокруг случайной искры.\n${card}`;

module.exports = { CRITIQUE_REQUEST, LAB_ERRORS, bankIdeaRequest, formatExamples, formatPlan, labIdeaForBank, sparkRequest };
