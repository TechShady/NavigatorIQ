const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const { prepareForecastHistory } = require("./forecastHistory.ts");

function loadForecastHelpers() {
  const filename = path.join(__dirname, "ForecastModal.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => id === "./PopupWindow" ? {}
    : id === "./escapeHtml" ? require("./escapeHtml.ts")
      : id === "./forecastHistory" ? require("./forecastHistory.ts")
        : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  return loaded.exports;
}

test("forecast fit excludes boundary buckets and offsets additional trailing buckets without shortening the horizon", () => {
  const values = [1000, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 1];
  for (let offset = 0; offset <= 5; offset++) {
    const result = prepareForecastHistory(values, offset, values.length * 60, 3 * 60, 60);
    assert.deepEqual(result.history, values.slice(1, values.length - 1 - offset));
    assert.equal(result.bucketMs, 60);
    assert.equal(result.excludedLeadingPoints, 1);
    assert.equal(result.excludedPoints, 1 + offset);
    assert.equal(result.forecastBuckets, 4 + offset);
    assert.equal(result.history.length + result.forecastBuckets, values.length + 2);
  }
});

test("forecast history keeps bucket positions and interpolates missing interior buckets", () => {
  const result = prepareForecastHistory([900, 10, NaN, 20, 15, 0], 0, 6 * 60, 3 * 60, 60);
  assert.deepEqual(result.history, [10, 15, 20, 15]);
  assert.equal(result.bucketMs, 60);
  assert.equal(result.excludedLeadingPoints, 1);
  assert.equal(result.excludedPoints, 1);
  assert.equal(result.interpolatedPoints, 1);
  assert.equal(result.forecastBuckets, 4);
});

test("manual offset is applied before missing buckets are interpolated", () => {
  const result = prepareForecastHistory([900, 10, NaN, 20, 15, 14, 0], 1, 7 * 60, 3 * 60, 60);
  assert.deepEqual(result.history, [10, 15, 20, 15]);
  assert.equal(result.excludedPoints, 2);
  assert.equal(result.interpolatedPoints, 1);
  assert.equal(result.forecastBuckets, 5);
});

test("no forecast is generated when fewer than two usable points remain", () => {
  assert.equal(prepareForecastHistory([5, 6, 7], 0, 180, 180, 60).forecastBuckets, 0);
  assert.equal(prepareForecastHistory([5, 6], 0, 120, 180, 60).forecastBuckets, 0);
  assert.equal(prepareForecastHistory([], 1, 120, 180, 60).forecastBuckets, 0);
});

test("percentage forecasts are capped to their valid range", () => {
  const { capForecast } = loadForecastHelpers();
  assert.deepEqual(capForecast([92, 104, -2], 100), [92, 100, 0]);
  assert.deepEqual(capForecast([92, 104, -2]), [92, 104, -2]);
});
