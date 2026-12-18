const { test } = require("node:test");
const assert = require("node:assert/strict");
const { compareSimulationPeriods, simulateTraffic } = require("./simulationAnalysis.ts");

test("recent and earlier correlations use their own aligned coverage and show relationship changes", () => {
  const traffic = Array.from({ length: 720 }, (_, i) => 10 + i % 20);
  const values = traffic.map((x, i) => i < 552 ? x : 50 - x);
  const periods = compareSimulationPeriods(traffic, values);
  assert.ok(periods.earlier.pcc > 0.99);
  assert.ok(periods.recent.pcc < -0.99);
  values.fill(null, 552, 650);
  assert.equal(compareSimulationPeriods(traffic, values).recent.pcc, null);
});

test("simulation fits paired aligned history and warns on extrapolation", () => {
  const traffic = Array.from({ length: 60 }, (_, i) => 10 + i % 20);
  const values = traffic.map(x => 2 * x + 5);
  traffic[3] = null;
  values[8] = null;
  const result = simulateTraffic(traffic, values, 100, false);
  assert.equal(result.points.length, 58);
  assert.ok(result.pcc > 0.99);
  assert.ok(result.validationImprovement > 0.99);
  assert.ok(Math.abs(result.estimate - (2 * result.scenarioTraffic + 5)) < 1e-8);
  assert.equal(result.extrapolated, true);
  assert.ok(result.lower <= result.estimate && result.upper >= result.estimate);
});

test("very large traffic increases remain valid scenarios without hiding extrapolation", () => {
  const traffic = Array.from({ length: 60 }, (_, i) => 10 + i % 20);
  const result = simulateTraffic(traffic, traffic.map(x => x * 0.1), 1000, false);
  assert.ok(result.estimate > result.baselineValue);
  assert.equal(result.extrapolated, true);
  assert.throws(() => simulateTraffic([Number.MAX_VALUE], [1], Number.MAX_VALUE, false), /too large/);
});

test("weak or insufficient evidence never produces an arbitrary forecast", () => {
  const traffic = Array.from({ length: 48 }, (_, i) => i + 1);
  const values = traffic.map((_, i) => i < 38 ? i + 1 : 0);
  const result = simulateTraffic(traffic, values, 50, false);
  assert.equal(result.estimate, null);
  assert.match(result.reason, /held-out/);
  assert.equal(simulateTraffic(Array(24).fill(10), Array(24).fill(20), 50, false).estimate, null);
  assert.equal(simulateTraffic([1, 2], [1, 2], 50, false).estimate, null);
  const tooSparse = simulateTraffic([...Array(80).fill(null), ...traffic], [...Array(80).fill(null), ...values], 50, false);
  assert.match(tooSparse.reason, /48 of 128 hours have both values/);
  assert.match(tooSparse.reason, /At least 64 paired hours/);
  assert.match(tooSparse.reason, /telemetry and retention/);
  const screenshot = simulateTraffic([...Array(626).fill(null), ...Array.from({ length: 94 }, (_, i) => i + 1)],
    [...Array(626).fill(null), ...Array.from({ length: 94 }, (_, i) => i + 2)], 50, false);
  assert.equal(screenshot.estimate, null);
  assert.match(screenshot.reason, /94 of 720 hours/);
  assert.match(screenshot.reason, /At least 360 paired hours/);
  assert.throws(() => simulateTraffic([1], [], 50, false), /matching intervals/);
});

test("simulation identifies the specific relationship and validation failures", () => {
  const traffic = Array.from({ length: 96 }, (_, i) => 10 + i % 4);
  const weak = simulateTraffic(traffic, traffic.map((_, i) => [90, 110, 110, 90][i % 4]), 50, false);
  assert.equal(weak.estimate, null);
  assert.match(weak.reason, /weak linear relationship \(PCC 0\.00; magnitude must be at least 0\.30\)/);
  assert.match(weak.reason, /different row-scoped traffic signal/);
  const reversed = simulateTraffic(traffic, traffic.map((x, i) => i < 76 ? x * 2 : 46 - x * 2), 50, false);
  assert.equal(reversed.estimate, null);
  assert.ok(Math.abs(reversed.pcc) >= 0.3);
  assert.match(reversed.reason, /did not outperform a constant baseline on held-out history/);
  assert.doesNotMatch(reversed.reason, /weak linear relationship/);
});

test("negative duration estimates are explained rather than presented as valid", () => {
  const traffic = Array.from({ length: 60 }, (_, i) => 10 + i % 20);
  const values = traffic.map(value => 30 - value);
  const result = simulateTraffic(traffic, values, 200, false);
  assert.equal(result.estimate, null);
  assert.match(result.reason, /negative value outside the metric's valid range/);
  const baseline = simulateTraffic(traffic, values, 0, false);
  assert.equal(baseline.estimate, baseline.baselineValue);
  assert.equal(baseline.extrapolated, false);
});

test("error-rate fallback is an explicit constant rate, never proportional to traffic", () => {
  const result = simulateTraffic(Array(24).fill(100), Array(24).fill(5), 50, true, 100);
  assert.equal(result.estimate, 5);
  assert.equal(result.scenarioTraffic, 150);
  assert.equal(result.constantRate, true);
  assert.match(result.reason, /constant-rate assumption/);
  assert.equal(result.lower, null);
});

test("bounded utilization does not yield physically impossible predictions", () => {
  const traffic = Array.from({ length: 48 }, (_, i) => i + 1);
  const values = traffic.map(x => x + 45);
  const result = simulateTraffic(traffic, values, 300, false, 100);
  assert.equal(result.estimate, null);
  assert.match(result.reason, /outside the metric's valid range/);
});
