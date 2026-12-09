const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const evidence = require("./deepDiveEvidence.ts");

const filename = path.join(__dirname, "watchpoints.ts");
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.require = id => id === "./deepDiveEvidence" ? evidence : require(id);
loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
const { createSavedWatchpoint, parseSavedWatchpoints, summarizeWatchpoint, watchpointRange } = loaded.exports;

function fixture() {
  const primary = [], indicator = [];
  for (let window = 0; window < 360; window++) {
    const position = window % 8;
    primary.push(0, position < 3 || position === 4 ? 10 : 0);
    indicator.push(position < 4 ? 10 : 0, 0);
  }
  const series = [
    { label: "INP", values: primary, scope: "Dimension: page.name = /checkout" },
    { label: "TTFB", values: indicator, scope: "Persona-wide" },
  ];
  const metrics = [
    { label: "INP", metricKey: "inp", aggregation: "avg" },
    { label: "TTFB", metricKey: "ttfb", aggregation: "avg" },
  ];
  const watchpoint = evidence.validateWatchpoint(series, 0, 0.75, 1);
  assert.ok(watchpoint);
  const saved = createSavedWatchpoint("digital", metrics, series, 0, watchpoint,
    { label: "/checkout", dimensionField: "page.name", dimensionValue: "/checkout" },
    0.75, 1, 60000, 120000, 180001);
  return { series, metrics, watchpoint, saved };
}

test("saved watchpoints retain fixed baselines, scope and only start after saving", () => {
  const { saved, watchpoint, series, metrics } = fixture();
  assert.equal(saved.evaluationStartMs, 240000);
  assert.deepEqual(saved.primaryBaseline, watchpoint.primaryBaseline);
  assert.equal(saved.primaryScope, series[0].scope);
  assert.deepEqual(parseSavedWatchpoints(JSON.stringify([saved])), [saved]);
  assert.throws(() => parseSavedWatchpoints(""), /JSON|Unexpected|end/i);
  assert.throws(() => parseSavedWatchpoints(JSON.stringify([{ ...saved, primaryBaseline: { mean: 0, std: 0, inverted: false } }])), /invalid format/);
  assert.throws(() => createSavedWatchpoint("digital", [...metrics, metrics[0]], series, 0, watchpoint, undefined, 0.75, 1, 60000, 120000, 180001), /ambiguous/);
});

test("future watchpoint evaluation uses saved baselines and keeps missing evidence explicit", () => {
  const { saved, series } = fixture();
  const end = 240000 + series[0].values.length * saved.bucketMs;
  const result = summarizeWatchpoint(saved, series[0], series[1], 240000, end);
  assert.equal(result.status, "holding");
  assert.equal(result.precision, 0.75);
  assert.equal(result.recall, 0.75);
  assert.equal(result.lift, 1.5);
  const weak = { ...series[1], values: series[1].values.map((_, i) => i % 2 === 0 ? 10 : 0) };
  assert.equal(summarizeWatchpoint(saved, series[0], weak, 240000, end).status, "weakening");
  const missing = { ...series[1], values: series[1].values.map(() => null) };
  const insufficient = summarizeWatchpoint(saved, series[0], missing, 240000, end);
  assert.equal(insufficient.status, "insufficient");
  assert.equal(insufficient.total, 0);
  assert.equal(insufficient.precision, null);
  assert.throws(() => summarizeWatchpoint(saved, { ...series[0], scope: "Persona-wide" }, series[1], 240000, end), /scope changed/);
  assert.throws(() => summarizeWatchpoint(saved, series[0], series[1], 240000, end + saved.bucketMs), /bucket range/);
});

test("future evaluation window is capped at 30 days and aligned to the original non-overlapping windows", () => {
  const { saved } = fixture();
  const now = saved.evaluationStartMs + 40 * 86400000 + 32000;
  const { startMs, endMs } = watchpointRange(saved, now);
  assert.ok(startMs >= saved.evaluationStartMs && endMs - startMs <= 30 * 86400000);
  assert.equal((startMs - saved.evaluationStartMs) % (2 * saved.bucketMs), 0);
  assert.equal(endMs % saved.bucketMs, 0);
});

test("investigation priorities use severity first and recurrence only within matching metrics", () => {
  const { rankInvestigations, investigationKey } = require("./investigateNext.ts");
  const items = [
    { severity: "yellow", title: "Many warnings", metricLabel: "B" },
    { severity: "red", title: "Rare critical", metricLabel: "A" },
    { severity: "red", title: "Frequent critical", metricLabel: "B" },
    { severity: "red", title: "No metric" },
  ];
  const assessment = {
    redItems: items.slice(1), yellowItems: items.slice(0, 1),
    bucketDetails: [0, 1, 2].map((bucketIndex) => ({
      bucketIndex, metrics: [
        { label: "A", zScore: bucketIndex === 0 ? 2 : 0 },
        { label: "B", zScore: 2 + bucketIndex },
      ],
    })),
  };
  const ranked = rankInvestigations(assessment, 1.5);
  assert.deepEqual(ranked.map(value => value.item.title), ["Frequent critical", "Rare critical", "No metric", "Many warnings"]);
  assert.equal(ranked[0].bucketIndex, 2);
  assert.equal(ranked[0].elevatedBuckets, 3);
  assert.equal(ranked[2].bucketIndex, undefined);
  const history = [
    { label: "A", episodes: 6, elevated: 12, valid: 90, total: 100, scope: "Persona-wide" },
    { label: "B", episodes: 10, elevated: 10, valid: 10, total: 100, scope: "Persona-wide" },
  ];
  assert.deepEqual(rankInvestigations(assessment, 1.5, history).map(value => value.item.title), ["Rare critical", "Frequent critical", "No metric", "Many warnings"]);
  const key = investigationKey("digital", "a", "b", 60000, 1.5, 3, [{ label: "A", metricKey: "a", aggregation: "avg" }]);
  const changed = investigationKey("digital", "a", "b", 60000, 1.5, 3, [{ label: "A", metricKey: "changed", aggregation: "avg" }]);
  assert.notEqual(key, changed);
});
