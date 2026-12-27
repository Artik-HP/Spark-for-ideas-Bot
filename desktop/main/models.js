const axios = require("axios");
const files = require("../../src/platform/files");
const { toSafeError } = require("../../src/utils/errors");

// The list of models and the state of the key, straight from OpenRouter. Neither request generates anything, so
// neither costs money. The list is kept for a day; without a connection the saved one is used.

const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 20000;

// "0.00000015" dollars per token → 0.15 per million; null when the price depends on the chosen provider ("-1").
function perMillion(price) {
  const value = Number(price);

  return Number.isFinite(value) && value >= 0 ? Math.round(value * 1e12) / 1e6 : null;
}

function describeModel(raw) {
  const inputs = raw.architecture?.input_modalities || [];
  const outputs = raw.architecture?.output_modalities || ["text"];

  if (typeof raw.id !== "string" || !outputs.includes("text")) {
    return null;
  }

  const input = perMillion(raw.pricing?.prompt);
  const output = perMillion(raw.pricing?.completion);

  return {
    id: raw.id,
    name: String(raw.name || raw.id).slice(0, 120),
    context: Number(raw.context_length) || 0,
    input,
    output,
    free: input === 0 && output === 0,
    tools: (raw.supported_parameters || []).includes("tools"),
    images: inputs.includes("image")
  };
}

function createModels({ filename, baseUrl, key, now = Date.now }) {
  let cache = null;

  async function get(pathname, headers = {}) {
    try {
      return (await axios.get(`${baseUrl()}${pathname}`, { headers, timeout: TIMEOUT_MS })).data;
    } catch (error) {
      throw toSafeError(error);
    }
  }

  function readSaved() {
    try {
      const saved = JSON.parse(files.readText(filename));

      return Array.isArray(saved.models) && Number.isFinite(saved.at) ? saved : null;
    } catch {
      return null;
    }
  }

  return {
    // { at, models, stale }: `stale` means that OpenRouter could not be reached and the list is an old one.
    async list({ refresh = false } = {}) {
      cache ||= readSaved();

      if (cache && !refresh && now() - cache.at < DAY_MS) {
        return { ...cache, stale: false };
      }

      try {
        const data = await get("/models");
        const models = (data?.data || []).map(describeModel).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));

        if (!models.length) throw new Error("MODELS_EMPTY");

        cache = { at: now(), models };
        files.writeFileAtomic(filename, JSON.stringify(cache));
        return { ...cache, stale: false };
      } catch (error) {
        if (cache) return { ...cache, stale: true };
        throw error;
      }
    },
    find(id) {
      cache ||= readSaved();
      return cache?.models.find((model) => model.id === id) || null;
    },
    // Asks OpenRouter about a key. 401 (thrown as an ApiError) means the key is wrong.
    async checkKey(value = key()) {
      const { data = {} } = await get("/key", { Authorization: `Bearer ${value}` });
      const number = (field) => (Number.isFinite(data[field]) ? data[field] : null);

      return { limit: number("limit"), left: number("limit_remaining"), usedToday: number("usage_daily"), used: number("usage"), freeTier: data.is_free_tier === true };
    }
  };
}

module.exports = { createModels, describeModel };
