const { looksLikeSparkCode } = require("../../src/ideas/code");
const { cleanWord, parseWordArgument } = require("../../src/ideas/word");
const { parseArgs } = require("../../src/companion/args");

// Commands of the bot typed in the chat. The model knows them from its prompt and may advise "/evolve код", so they must
// work here as well: some start an action, some open a screen of the application.

const PARTS = { plan: "plan", план: "plan", spec: "spec", тз: "spec", mvp: "mvp", мвп: "mvp", project: "project", всё: "project", все: "project" };
const PERSONAS = { идеи: "ideas", ideas: "ideas", собеседник: "companion", companion: "companion", классика: "classic", classic: "classic" };
const HELP = [
  "Здесь работают команды бота:",
  "/idea тема, /brainstorm тема, /word слово — придумать идеи;",
  "/evolve код, /combine код код, /plan, /spec, /mvp, /project код — работа с сохранённой идеей;",
  "/spark код — открыть искру по коду, /challenge твоя идея — ответить на челлендж дня;",
  "/spark, /ideas, /frame, /lab, /challenge, /reset — открыть нужный экран;",
  "/style идеи, собеседник или классика — сменить характер."
].join("\n");

const say = (text) => ({ text, ideas: [] });

function parseCommand(message) {
  const match = message.match(/^\/([a-z_]+)(?:\s+([\s\S]*))?$/i);

  if (!match) return null;

  const name = match[1].toLowerCase();
  const argument = (match[2] || "").trim();
  const words = argument.split(/\s+/).filter(Boolean);

  switch (name) {
    case "idea":
    case "brainstorm":
      return argument ? { action: name, topic: argument } : { open: "spark" };
    case "word": {
      const { platform, word } = parseWordArgument(argument);

      return word ? { action: "word", platform: platform || "windows", word: cleanWord(word) } : say("Напиши слово, например: /word кофе");
    }
    case "evolve":
      return words[0] ? { action: "work", kind: "evolve", id: words[0] } : say("Укажи код идеи: /evolve a1b2c3d4. Коды видны в банке.");
    case "combine":
      return words[1] ? { action: "work", kind: "combine", id: words[0], second: words[1] } : say("Укажи коды двух идей: /combine a1b2c3d4 e5f6a7b8.");
    case "plan":
    case "spec":
    case "mvp":
    case "project":
      return words[0]
        ? { action: "work", kind: "project", id: words[0], part: name === "project" ? PARTS[(words[1] || "").toLowerCase()] || "project" : name }
        : say(`Укажи код идеи: /${name} a1b2c3d4. Коды видны в банке.`);
    case "style": {
      const persona = PERSONAS[argument.toLowerCase()];

      return persona ? { action: "persona", persona } : say("Характеры: /style идеи, /style собеседник, /style классика.");
    }
    case "spark":
      return { open: "spark", ...(looksLikeSparkCode(argument) ? { code: argument } : {}) };
    case "modes":
    case "techniques":
      return { open: "spark" };
    case "challenge":
      return argument ? { action: "challenge", idea: argument } : { open: "challenge" };
    case "ideas": {
      const [first = "", second = ""] = words;
      const shown = ["show", "history", "история"].includes(first.toLowerCase()) ? parseArgs({ id: second }, { id: { type: "string", max: 20 } }) : null;

      return { open: "bank", ...(shown?.ok ? { id: shown.value.id } : { query: ["export", "clear", "del", "revert"].includes(first) ? "" : argument.slice(0, 200) }) };
    }
    case "frame":
    case "taste":
      return { open: "profile" };
    case "lab":
      return { open: "lab" };
    case "status":
      return { open: "settings" };
    case "reset":
      return { open: "reset" };
    case "help":
    case "start":
      return say(HELP);
    default:
      return say(`Команды /${name.slice(0, 32)} в приложении нет.\n\n${HELP}`);
  }
}

module.exports = { parseCommand };
