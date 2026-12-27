// What the person reads when the model called functions and then answered with no text at all. These texts are for
// people and in Russian; the hints in hints.js are read by the model and stay separate. No second request is made to
// the model: the reply is built from the outcomes the engine has already seen.

const { renderIdeaReadResult } = require("../ideas/render");

const DONE = "Готово.";
const RETRY = "Попробуй ещё раз или скажи иначе.";

const REASONS = {
  looks_like_a_secret: "это похоже на пароль, ключ или номер карты, такое я не сохраняю.",
  storage_full: "хранилище заполнено, ничего не сохранено.",
  store_full: "хранилище заполнено, ничего не сохранено.",
  too_many_ideas: "в банке уже максимум идей, сначала удали ненужные (/ideas del код).",
  similar_idea: "похожая идея уже есть в банке. Посмотри /ideas и скажи, развить её или сохранить новую отдельно.",
  too_many_reminders: "напоминаний уже максимум, лишние можно отменить в /reminders.",
  too_many_reminders_in_chat: "в этом чате уже максимум напоминаний, лишние можно отменить в /reminders."
};

const IDEA_READ_REASONS = {
  invalid_id: "укажи восьмизначный код из /ideas.",
  not_found: "идея с таким кодом не найдена. Проверь код в /ideas."
};

// A refusal stands unless the same function was called again later: the model fixed its arguments, and only the latest
// answer, a success or another refusal, says how things are now.
function unresolvedFailures(outcomes) {
  return outcomes.filter((outcome, index) => !outcome.ok &&
    !outcomes.slice(index + 1).some((later) => later.name === outcome.name));
}

// `outcomes` is [{ name, ok, error, result }] in the order the calls ran.
function fallbackReply(outcomes = []) {
  const [failed] = unresolvedFailures(outcomes);
  const successful = outcomes.filter((outcome) => outcome.ok);
  const bankReplies = successful.map(({ name, result }) => renderIdeaReadResult(name, result)).filter(Boolean);
  const bankText = [...new Set(bankReplies)].join("\n\n");

  if (!failed) {
    return bankText || DONE;
  }

  const reason = (failed.name === "idea_get" ? IDEA_READ_REASONS[failed.error] : null) || REASONS[failed.error];

  if (successful.length) {
    const partial = `Сделано не всё: ${reason || `одно из действий не выполнилось. ${RETRY}`}`;
    return [partial, bankText].filter(Boolean).join("\n\n");
  }

  return reason ? `Не получилось: ${reason}` : `Действие не выполнилось. ${RETRY}`;
}

module.exports = {
  DONE,
  fallbackReply,
  unresolvedFailures
};
