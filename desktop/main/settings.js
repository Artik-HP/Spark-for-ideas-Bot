const files = require("../../src/platform/files");
const { parseArgs } = require("../../src/companion/args");

// Settings of the application, without secrets: settings.json in the data folder. The key lives in key-store.js.

const MODEL_ID = /^[~A-Za-z0-9._-]{1,60}\/[A-Za-z0-9._:-]{1,100}$/;
// "Ctrl+Alt+I": two of Ctrl, Alt, Shift and Win, otherwise Ctrl+C would open the window instead of copying in every
// program. One is enough for F1–F12, but Alt+F4 belongs to Windows. The same rule: readCombination in the settings screen.
const HOTKEY = /^(?!Alt\+F4$)(?=.*\b(?:Ctrl|Alt|Super)\+)(?:(?:(?:Ctrl|Alt|Shift|Super)\+){2,4}(?:[A-Z0-9]|Space)|(?:(?:Ctrl|Alt|Shift|Super)\+){1,4}F(?:[1-9]|1[0-2]))$/;
const THEMES = ["system", "light", "dark"];

const DEFAULTS = Object.freeze({
  model: "openai/gpt-4o-mini",
  // Empty: the same model as in the chat.
  imageModel: "",
  labModel: "",
  // Empty: the core chooses, with several spare ones.
  sttModel: "",
  fallbackModels: [],
  favorites: [],
  dailyTokens: 0,
  dailyDollars: 0,
  name: "",
  theme: "system",
  hotkey: "Ctrl+Alt+I",
  closeToTray: true
});

const model = {
  type: "custom",
  parse: (raw) => (typeof raw === "string" && MODEL_ID.test(raw) ? { ok: true, value: raw } : { ok: false, error: "model must look like author/model" })
};

const modelOrEmpty = { type: "custom", parse: (raw) => (raw === "" ? { ok: true, value: "" } : model.parse(raw)) };

const SPEC = {
  model,
  imageModel: modelOrEmpty,
  labModel: modelOrEmpty,
  sttModel: modelOrEmpty,
  fallbackModels: { type: "list", maxItems: 3, item: model },
  favorites: { type: "list", maxItems: 50, item: model },
  dailyTokens: { type: "int", min: 0, max: 1e9 },
  dailyDollars: {
    type: "custom",
    parse: (raw) => (typeof raw === "number" && raw >= 0 && raw <= 10000 ? { ok: true, value: raw } : { ok: false, error: "dailyDollars must be a number from 0 to 10000" })
  },
  name: { type: "string", min: 0, max: 32 },
  theme: { type: "enum", values: THEMES },
  hotkey: { type: "custom", parse: (raw) => (raw === "" || (typeof raw === "string" && HOTKEY.test(raw)) ? { ok: true, value: raw } : { ok: false, error: "hotkey must look like Ctrl+Alt+I" }) },
  closeToTray: { type: "bool" }
};

// A damaged field falls back to its default alone: one bad value must not cost the rest of the settings.
function clean(saved) {
  const settings = { ...DEFAULTS };

  for (const name of Object.keys(SPEC)) {
    const parsed = parseArgs({ [name]: saved?.[name] }, { [name]: SPEC[name] });

    if (parsed.ok && parsed.value[name] !== undefined) {
      settings[name] = parsed.value[name];
    }
  }

  return settings;
}

function createSettings(filename) {
  let current = DEFAULTS;

  if (files.exists(filename)) {
    // A file that another program holds is not a damaged one: the application does not start, and the limits stay.
    const text = files.readText(filename);

    try {
      current = clean(JSON.parse(text));
    } catch {
      // Not JSON: put aside, never overwritten.
      files.rename(filename, `${filename}.corrupt-${Date.now()}`);
    }
  }

  return {
    get: () => ({ ...current }),
    // `patch` has already passed SPEC (ipc.js).
    update(patch) {
      const next = clean({ ...current, ...patch });

      files.makeParent(filename);
      files.writeFileAtomic(filename, JSON.stringify(next, null, 2));
      current = next;
      return { ...current };
    }
  };
}

// The same names and the same checks as the bot's .env (src/config.js).
function toConfig(settings, { memoryFile, key, timeZone, baseUrl }) {
  return {
    MEMORY_FILE: memoryFile,
    OPENROUTER_API_KEY: key,
    OPENROUTER_BASE_URL: baseUrl,
    OPENROUTER_MODEL: settings.model,
    OPENROUTER_VISION_MODEL: settings.imageModel || settings.model,
    AI_LAB_MODEL: settings.labModel,
    OPENROUTER_STT_MODEL: settings.sttModel,
    // Above the longest message of the window (8000) and an answer with many ideas: the talk keeps them whole.
    MAX_MESSAGE_CONTENT_CHARS: 12000,
    // The bot protects its owner from other people; here the person pays and has limits of their own.
    AI_LAB_DAILY_REQUESTS: 200,
    OPENROUTER_FALLBACK_MODELS: settings.fallbackModels.join(","),
    AI_DAILY_TOKEN_BUDGET: settings.dailyTokens,
    AI_DAILY_COST_BUDGET: settings.dailyDollars,
    BOT_TIMEZONE: timeZone,
    LOG_LEVEL: "warn"
  };
}

module.exports = { DEFAULTS, SPEC, createSettings, toConfig };
