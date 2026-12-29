const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { readPort, until } = require("../../desktop/driver");

const lockError = (code) => Object.assign(new Error(`${code}: resource busy or locked`), { code });

test("порт отладки: нет файла — пустая строка, есть файл — его текст", (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "spark-driver-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));

  assert.equal(readPort(profile), "");
  fs.writeFileSync(path.join(profile, "DevToolsActivePort"), "51234\n/devtools/browser/abc");
  assert.equal(readPort(profile), "51234\n/devtools/browser/abc");
});

for (const code of ["EBUSY", "EPERM"]) {
  test(`порт отладки: ${code} пока Chromium пишет файл — порт ещё неизвестен, ожидание спрашивает снова`, async (t) => {
    let calls = 0;
    t.mock.method(fs, "readFileSync", () => {
      calls++;
      if (calls < 3) throw lockError(code);
      return "40000\n/devtools/browser/x";
    });

    assert.equal(readPort("профиль"), null);
    assert.equal(await until(() => readPort("профиль"), "порт отладки", 2000), "40000\n/devtools/browser/x");
    assert.equal(calls, 3);
  });
}

test("порт отладки: другие ошибки чтения не глотаются", (t) => {
  t.mock.method(fs, "readFileSync", () => {
    throw lockError("EACCES");
  });

  assert.throws(() => readPort("профиль"), { code: "EACCES" });
});
