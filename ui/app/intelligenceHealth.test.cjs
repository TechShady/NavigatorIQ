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
