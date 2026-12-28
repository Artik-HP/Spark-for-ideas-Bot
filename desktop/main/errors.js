// What the window may learn about a failure: a code and a sentence for the person. The stack, the request and the key
// stay in the main process.
class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AppError";
    this.code = code;
  }
}

const BY_CODE = {
  CANCELLED: "Ответ отменён.",
  NO_KEY: "Чтобы отвечала модель, добавь ключ OpenRouter в настройках. Искры, наброски и банк работают и без него.",
  AI_BUDGET_EXCEEDED: "Дневной лимит расходов на сегодня исчерпан, он обнулится в 00:00 UTC. Лимит меняется в настройках.",
  EMPTY_TRANSCRIPT: "В записи не слышно слов. Попробуй ещё раз, ближе к микрофону.",
  STT_TIMEOUT: "Запись не успела расшифроваться. Попробуй покороче.",
  EMPTY_REPLY: "Модель вернула пустой ответ. Попробуй ещё раз или выбери другую модель.",
  ECONNABORTED: "OpenRouter не ответил вовремя. Попробуй ещё раз.",
  ETIMEDOUT: "OpenRouter не ответил вовремя. Попробуй ещё раз."
};

const BY_STATUS = {
  400: "Модель не приняла запрос: возможно, разговор не помещается в её память. Забудь разговор или выбери в настройках другую модель.",
  401: "OpenRouter не принял ключ. Проверь его в настройках.",
  402: "На счёте OpenRouter закончились средства.",
  403: "OpenRouter отклонил запрос: у ключа нет доступа к этой модели или сработал фильтр.",
  404: "Этой модели в OpenRouter нет. Выбери другую в настройках.",
  408: "OpenRouter не ответил вовремя. Попробуй ещё раз.",
  429: "Слишком много запросов к модели. Подожди минуту или выбери другую модель."
};

const NETWORK = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "EPIPE", "ERR_NETWORK", "ENETUNREACH"]);

function describeFailure(error) {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message };
  }

  if (BY_CODE[error?.code]) {
    return { code: error.code, message: BY_CODE[error.code] };
  }

  if (NETWORK.has(error?.code)) {
    return { code: "OFFLINE", message: "Нет связи с OpenRouter. Проверь интернет: искры, наброски и банк работают и без него." };
  }

  if (BY_STATUS[error?.status]) {
    return { code: `HTTP_${error.status}`, message: BY_STATUS[error.status] };
  }

  if (error?.status >= 500) {
    return { code: `HTTP_${error.status}`, message: "У поставщика модели сбой. Попробуй позже или выбери другую модель." };
  }

  return { code: "FAILED", message: "Не получилось. Попробуй ещё раз." };
}

module.exports = { AppError, describeFailure };
