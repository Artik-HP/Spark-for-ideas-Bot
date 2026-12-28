// What a model writes is mostly plain text with a little Markdown. It becomes a list of blocks here and DOM nodes in
// `renderText`; there is no HTML in between, so a reply cannot bring its own markup.

// The text of a file: Excel in Russian writes Windows-1251, the older PowerShell writes UTF-16. The end may be cut in the
// middle of a letter.
export function decodeText(bytes) {
  const [first, second] = bytes;
  const wide = first === 0xFF && second === 0xFE ? "utf-16le" : first === 0xFE && second === 0xFF ? "utf-16be" : "";

  if (wide) return new TextDecoder(wide).decode(bytes, { stream: true });
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return new TextDecoder("windows-1251").decode(bytes);
  }
}

const INLINE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|(\/(?:evolve|plan|spec|mvp|project|ideas show) [0-9a-f]{8})\b/g;

export function parseInline(text) {
  const parts = [];
  let at = 0;

  for (const match of text.matchAll(INLINE)) {
    if (match.index > at) parts.push({ type: "text", text: text.slice(at, match.index) });
    if (match[1]) parts.push({ type: "strong", text: match[1] });
    else if (match[2]) parts.push({ type: "code", text: match[2] });
    else parts.push({ type: "command", text: match[3] });
    at = match.index + match[0].length;
  }

  if (at < text.length) parts.push({ type: "text", text: text.slice(at) });
  return parts;
}

export function parseText(source) {
  const blocks = [];
  let lines = null;
  let code = null;

  for (const line of String(source).split("\n")) {
    const fence = line.match(/^\s*```(\S*)/);

    if (code) {
      if (fence) code = null;
      else code.text += `${code.text ? "\n" : ""}${line}`;
    } else if (fence) {
      code = { type: "code", text: "" };
      lines = null;
      blocks.push(code);
    } else if (!line.trim()) {
      lines = null;
    } else if (/^#{1,4}\s+/.test(line)) {
      lines = null;
      blocks.push({ type: "heading", parts: parseInline(line.replace(/^#+\s+/, "").replaceAll("**", "")) });
    } else {
      if (!lines) {
        lines = [];
        blocks.push({ type: "paragraph", lines });
      }
      lines.push(parseInline(line.replace(/^(\s*)[*-]\s+/, "$1• ")));
    }
  }

  return blocks;
}

function renderInline(document, parts, onCommand) {
  return parts.map((part) => {
    if (part.type === "text") return document.createTextNode(part.text);

    const node = document.createElement(part.type === "command" ? "button" : part.type);

    node.textContent = part.text;
    if (part.type === "command") {
      node.type = "button";
      node.className = "command";
      node.addEventListener("click", () => onCommand(part.text));
    }
    return node;
  });
}

export function renderText(source, { onCommand = () => {} } = {}) {
  return parseText(source).map((block) => {
    if (block.type === "code") {
      const pre = document.createElement("pre");

      pre.textContent = block.text;
      return pre;
    }

    const node = document.createElement(block.type === "heading" ? "h3" : "p");

    if (block.type === "heading") {
      node.append(...renderInline(document, block.parts, onCommand));
    } else {
      block.lines.forEach((parts, index) => node.append(...(index ? [document.createElement("br")] : []), ...renderInline(document, parts, onCommand)));
    }
    return node;
  });
}
