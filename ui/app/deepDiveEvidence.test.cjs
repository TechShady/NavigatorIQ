const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spikeEpisodes } = require("./deepDiveAnalysis.ts");
const { recurrenceInterval, validateWatchpoint } = require("./deepDiveEvidence.ts");

test("episodes split at missing and normal buckets and retain peak", () => {
  assert.deepEqual(spikeEpisodes([true, true, null, true, false], [2, 3, null, 4, 0]), [
    { start: 0, end: 2, peak: 3 }, { start: 3, end: 4, peak: 4 },
  ]);
});

test("daily block interval requires coverage and spikes across days", () => {
  assert.equal(recurrenceInterval(Array(40).fill(false), 4), null);
  const events = Array.from({ length: 40 }, (_, i) => i % 4 === 0);
  assert.equal(recurrenceInterval(events, 4), null);
  events[1] = true;
  const interval = recurrenceInterval(events, 4);
  assert.ok(interval && interval.low <= 0.275 && interval.high >= 0.275 && interval.blocks === 10);
  assert.equal(recurrenceInterval(Array(40).fill(null), 4), null);
});

test("watchpoint uses a held-out period and declines insufficient or nonpredictive data", () => {
  const primary = [], indicator = [];
  for (let window = 0; window < 3600; window++) {
    const position = window % 8;
    primary.push(0, position < 3 || position === 4 ? 10 : 0);
    indicator.push(position < 4 ? 10 : 0, 0);
  }
  const series = [
    { label: "primary", values: primary, scope: "same" },
    { label: "signal", values: indicator, scope: "same" },
  ];
  const result = validateWatchpoint(series, 0, 0.75, 1, 240);
  assert.ok(result);
  assert.equal(result.label, "signal");
  assert.equal(result.trainingEnd, 4800);
  assert.equal(result.precision, 0.75);
  assert.equal(result.recall, 0.75);
  assert.equal(result.lift, 1.5);
  assert.equal(result.falseAlertRate, 0.25);
  assert.equal(result.interval, null);
  const varied = [...primary];
  varied[4801] = 0;
  const variedResult = validateWatchpoint([{ ...series[0], values: varied }, series[1]], 0, 0.75, 1, 240);
  assert.ok(variedResult && variedResult.interval && variedResult.interval.days === 10);
  assert.ok(variedResult.interval.precisionLow < variedResult.interval.precisionHigh);
  assert.equal(validateWatchpoint(series.map(item => ({ ...item, values: item.values.slice(0, 40) })), 0, 0.75, 1), null);
  assert.equal(validateWatchpoint([series[0]], 0, 0.75, 1), null);
});

test("holdout cannot choose the indicator or refit the training baseline", () => {
  const primary = [], selected = [], decoy = [];
  for (let window = 0; window < 3600; window++) {
    const position = window % 8;
    primary.push(0, position < 3 || position === 4 ? 10 : 0);
    selected.push(position < 4 ? 10 : 0, 0);
    const decoyAlert = window < 2400 ? [0, 3, 5, 6].includes(position) : position < 3 || position === 4;
    decoy.push(decoyAlert ? 10 : 0, 0);
  }
  const series = [
    { label: "primary", values: primary, scope: "same" },
    { label: "training winner", values: selected, scope: "same" },
    { label: "holdout-only winner", values: decoy, scope: "same" },
  ];
  assert.equal(validateWatchpoint(series, 0, 0.75, 1).label, "training winner");
  const changedScale = selected.map((value, i) => i >= 4800 ? value / 10 : value);
  assert.equal(validateWatchpoint([series[0], { ...series[1], values: changedScale }], 0, 0.75, 1), null);
});
