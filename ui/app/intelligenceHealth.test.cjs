const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

const filename = path.join(__dirname, "intelligence.ts");
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.require = () => ({});
loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);

test("overall health uses inclusive red, yellow, and green score boundaries", () => {
  for (const [score, severity] of [[0, "red"], [60, "red"], [61, "yellow"], [80, "yellow"], [81, "green"], [100, "green"]]) {
    assert.equal(loaded.exports.healthSeverity(score), severity);
  }
});

test("custom global thresholds determine all three health ranges", () => {
  const thresholds = { yellowMin: 40, greenMin: 90 };
  for (const [score, severity] of [[39, "red"], [40, "yellow"], [89, "yellow"], [90, "green"]]) {
    assert.equal(loaded.exports.healthSeverity(score, thresholds), severity);
  }
});

test("assessment applies configured health boundaries without changing its score", () => {
  const metric = { label: "Latency", timeline: [5, 5, 5], fmt: String };
  const config = { label: "Latency", warningThreshold: 4, criticalThreshold: 10 };
  const args = [{}, {}, "developer", {}, { label: "test" }, [metric], [config]];
  const standard = loaded.exports.computeAssessment(...args);
  const customized = loaded.exports.computeAssessment(...args, { yellowMin: 50, greenMin: 90 });
  assert.equal(standard.healthScore, 60);
  assert.equal(standard.overallHealth, "red");
  assert.equal(customized.healthScore, 60);
  assert.equal(customized.overallHealth, "yellow");
});

test("healthy inverted metrics do not create hot buckets but below-threshold drops do", () => {
  const config = { label: "Conversion Rate", warningThreshold: 50, criticalThreshold: 30 };
  const make = values => loaded.exports.computeAssessment({}, {}, "digital", {}, { label: "test" },
    [{ label: config.label, timeline: values, inverted: true, fmt: String }], [config]);
  const healthy = make([92.31, 99, 99, 99, 99, 99, 99, 99]);
  assert.equal(healthy.heatScores[0], 0);
  assert.ok(healthy.bucketDetails[0].metrics[0].zScore > 0);
  assert.equal(healthy.bucketDetails[0].metrics[0].inverted, true);
  const low = make([25, 99, 99, 99, 99, 99, 99, 99]);
  assert.ok(low.heatScores[0] > 1);
});

test("bucket details preserve each metric's returned boundaries after dropping the last bucket", () => {
  const start = Date.parse("2026-12-11T00:00:00Z");
  const make = (label, offset) => ({ label, timeline: [1, 2, 3, 4], fmt: String, timeframe: { startMs: start + offset, endMs: start + offset + 1200000 } });
  const assessment = loaded.exports.computeAssessment({}, {}, "developer", {}, { label: "test" }, [make("A", 0), make("B", 60000)], []);
  assert.equal(assessment.bucketDetails.length, 3);
  assert.deepEqual(assessment.bucketDetails[2].metrics.map(m => m.bucketRange), [
    { from: '"2026-12-11T00:10:00.000Z"', to: '"2026-12-11T00:15:00.000Z"' },
    { from: '"2026-12-11T00:11:00.000Z"', to: '"2026-12-11T00:16:00.000Z"' },
  ]);
});
