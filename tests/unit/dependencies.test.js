const test = require("node:test");
const assert = require("node:assert/strict");

// package.json pins a patched domutils under GramJS (telegram → htmlparser2 → domutils). The patched line is an ES
// module loaded with require(), so this checks the real packages together and not only that they are installed.
test("GramJS разбирает HTML с закреплённой исправленной версией domutils", () => {
  const { HTMLParser } = require("telegram/extensions/html");
  const [text, entities] = HTMLParser.parse("<b>жирный</b> и <a href=\"https://example.com/\">ссылка</a>");

  assert.equal(text, "жирный и ссылка");
  assert.deepEqual(entities.map((entity) => entity.className), ["MessageEntityBold", "MessageEntityTextUrl"]);
  assert.equal(typeof require("htmlparser2").DomUtils.textContent, "function");
});
