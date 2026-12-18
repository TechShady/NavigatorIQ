const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

function loadData(executeDetailQuery, fetchDeepDiveSeries = async () => ({ series: [], errors: [] })) {
  const filename = path.join(__dirname, "DimensionScanData.ts");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  const dataFilename = path.join(__dirname, "DeepDiveData.ts");
  const realDataModule = new Module(dataFilename, module);
  realDataModule.filename = dataFilename;
  realDataModule.require = id => id === "./DqlDrillData" ? { executeDetailQuery } : require(path.resolve(__dirname, `${id}.ts`));
  realDataModule._compile(ts.transpileModule(fs.readFileSync(dataFilename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, dataFilename);
  const realData = realDataModule.exports;
  loaded.require = id => id === "./DqlDrillData" ? { executeDetailQuery }
    : id === "./DeepDiveData" ? { ...realData, fetchDeepDiveSeries }
    : require(path.resolve(__dirname, `${id}.ts`));
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
  return loaded.exports;
}

const bucketMs = 3600000;
const endMs = Date.parse("2026-12-01T00:00:00Z");
const startMs = endMs - 86400000;
const timeframe = { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() };

test("scan caps candidates per dimension, batches history and retains missing rows", async () => {
  const calls = [];
  const data = loadData(async query => {
    calls.push(query);
    if (query.includes("scalar:true")) return Array.from({ length: 26 }, (_, index) => ({
      displayName: `Host ${index}`, dimensionValue: `HOST-${index}`, avg: String(100 - index),
    }));
    return [{ dimensionValue: "HOST-0", timeframe, value: Array.from({ length: 24 }, (_, i) => [3, 4, 5, 12].includes(i) ? 10 : 0) }];
  });
  const metric = { label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg", dimensionConfig: { dimensions: "dt.entity.host" } };
  const result = await data.scanDimensions([metric], endMs, bucketMs, 1, 1.5, 2, () => true, () => {});
  const group = result.groups[0];
  assert.equal(group.truncated, true);
  assert.equal(group.candidates.length, 25);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /limit 26/);
  assert.match(calls[1], /by:\{dt.smartscape.host\}/);
  assert.equal(group.candidates[0].analysis.valid, 24);
  assert.equal(group.candidates[0].analysis.longestEpisode, 3);
  assert.equal(group.candidates[1].analysis.valid, 0);
  assert.equal(group.detailed.name, "Host 0");
});

test("affected-event counts use valid hot and normal buckets with unknown dimensions retained", async () => {
  const data = loadData(async query => {
    assert.match(query, /toDouble\(__sample\) \/ 1000000\.0 >= 2500/);
    const array = (...values) => [...values, ...Array(24 - values.length).fill("0")];
    return [
      { name: "US", unclassified: false, timeframe, total: array("5", "5", "3", "2"), affected: array("3", "4", "1", "0") },
      { name: "Unknown", unclassified: true, timeframe, total: array("2", "1", "1", "1"), affected: array("1", "1", "0", "1") },
    ];
  });
  const metric = { label: "LCP", metricKey: "dt.frontend.web.page.largest_contentful_paint", aggregation: "avg", displayUnit: "µs->ms", warningThreshold: 2500 };
  const target = { dimensionField: "frontend.name", dimensionValue: "Store" };
  const timeline = [true, true, false, false, ...Array(20).fill(null)];
  const result = await data.fetchAffectedBreakdown(metric, target, "geo.country.iso_code", "Country", timeline, startMs, endMs, bucketMs);
  assert.equal(result.hotTotal, 13);
  assert.equal(result.hotAffected, 9);
  assert.equal(result.normalTotal, 7);
  assert.equal(result.normalAffected, 2);
  assert.equal(result.slices.find(slice => slice.unclassified).hot, 2);
});

test("unsupported thresholds and incomplete affected counts are reported unavailable", async () => {
  const data = loadData(async () => [{ name: "US", unclassified: false, timeframe, total: Array(24).fill(1), affected: Array(24).fill(2) }]);
  const target = { dimensionField: "frontend.name", dimensionValue: "Store" };
  const timeline = Array(24).fill(true);
  const metric = { label: "LCP", metricKey: "dt.frontend.web.page.largest_contentful_paint", aggregation: "avg", displayUnit: "µs->ms", warningThreshold: 2500 };
  assert.match((await data.fetchAffectedBreakdown(metric, target, "browser.name", "Browser", timeline, startMs, endMs, bucketMs)).error, /exceed/);
  assert.match((await data.fetchAffectedBreakdown({ ...metric, displayUnit: "raw" }, target, "browser.name", "Browser", timeline, startMs, endMs, bucketMs)).error, /verified units/);
});

test("partial grouped history is surfaced as a failure rather than a normal finding", async () => {
  let call = 0;
  const data = loadData(async () => {
    if (!call++) return [{ displayName: "Host", dimensionValue: "HOST-1", avg: 10 }];
    throw new Error("Query was sampled");
  });
  const result = await data.scanDimensions([{ label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg" }], endMs, bucketMs, 1, 1.5, 2, () => true, () => {});
  assert.match(result.groups[0].error, /sampled/);
  assert.equal(result.groups[0].candidates[0].analysis, undefined);
});

test("sustained warning threshold violations remain visible when the relative baseline is flat", async () => {
  let call = 0;
  const data = loadData(async () => !call++
    ? [{ displayName: "Host", dimensionValue: "HOST-1", avg: 90 }]
    : [{ dimensionValue: "HOST-1", timeframe, value: Array(24).fill(90) }]);
  const metric = { label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg", displayUnit: "pct", warningThreshold: 70, criticalThreshold: 85 };
  const result = await data.scanDimensions([metric], endMs, bucketMs, 1, 1.5, 2, () => true, () => {});
  const candidate = result.groups[0].candidates[0];
  assert.equal(candidate.analysis.elevated, 0);
  assert.equal(candidate.warning.elevated, 24);
  assert.equal(candidate.warning.longestEpisode, 24);
  assert.equal(result.groups[0].detailed.basis, "warning");
});

test("frontend duration thresholds use milliseconds rather than the history's display scale", () => {
  const data = loadData(async () => []);
  const metric = { label: "Duration", metricKey: "dt.frontend.user_action.duration", aggregation: "avg", displayUnit: "ms", warningThreshold: 3000 };
  const result = data.warningHistory(metric, "dt.smartscape.frontend", false, { values: [250, 300, null], label: "Duration", scope: "dimension" });
  assert.deepEqual(result.timeline, [false, true, null]);
});

test("persona-wide fallback series are excluded from row-level relationships", async () => {
  const cpu = { label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg" };
  const memory = { label: "Memory", metricKey: "dt.host.memory.usage", aggregation: "avg" };
  const data = loadData(async query => query.includes("scalar:true")
    ? [{ displayName: "Host", dimensionValue: "HOST-1", avg: 10 }]
    : [{ dimensionValue: "HOST-1", timeframe, value: Array.from({ length: 24 }, (_, i) => [3, 4, 5, 12].includes(i) ? 10 : 0) }],
  async metrics => ({
    series: metrics.map(metric => ({ label: metric.label, values: Array(24).fill(10), scope: "Persona-wide (entity history unavailable)" })),
    errors: [],
  }));
  const result = await data.scanDimensions([cpu, memory], endMs, bucketMs, 1, 1.5, 2, () => true, () => {});
  assert.deepEqual(result.groups[0].detailed.series.map(series => series.label), ["CPU"]);
  assert.match(result.groups[0].detailed.errors[0], /incompatible scope excluded/);
});
