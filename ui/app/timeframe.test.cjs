const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const filename = path.join(__dirname, "timeframe.ts");
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = module.paths;
loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const { getTimeframeInfo, intervalMilliseconds } = loaded.exports;

test("resolves relative and absolute selections and compares an equal prior period", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const relative = getTimeframeInfo({ from: "now()-2h", to: "now()" }, now);
  assert.equal(JSON.parse(relative.from), "2026-12-16T10:00:00.000Z");
  assert.equal(JSON.parse(relative.prevFrom), "2026-12-16T08:00:00.000Z");
  assert.equal(relative.prevTo, relative.from);
  const later = getTimeframeInfo({ from: "now()-2h", to: "now()" }, now + 60000);
  assert.equal(Date.parse(JSON.parse(later.to)) - Date.parse(JSON.parse(relative.to)), 60000);
  const fixed = getTimeframeInfo({ from: "2026-12-01T10:00:00Z", to: "2026-12-02T10:00:00Z" }, now);
  assert.equal(JSON.parse(fixed.prevFrom), "2026-11-30T10:00:00.000Z");
});

test("adapts supported bucket sizes and rejects invalid ranges", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  for (const days of [1 / 24, 1, 7, 30, 365, 3650]) {
    const info = getTimeframeInfo({ from: new Date(now - days * 86400000).toISOString(), to: new Date(now).toISOString() }, now);
    assert.ok(days * 86400000 / intervalMilliseconds(info.interval) <= (days <= 3000 ? 100 : 1500));
  }
  assert.throws(() => getTimeframeInfo({ from: "bad", to: "now()" }, now), /valid timeframe/);
  assert.throws(() => getTimeframeInfo({ from: "now()", to: "now()-1h" }, now), /valid timeframe/);
  assert.throws(() => getTimeframeInfo({ from: "1677-10-01T00:00:00Z", to: "1677-11-01T00:00:00Z" }, now), /comparison period/);
});
