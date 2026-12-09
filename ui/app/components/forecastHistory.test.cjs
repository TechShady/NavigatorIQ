const { test } = require("node:test");
const assert = require("node:assert/strict");
const { prepareForecastHistory } = require("./forecastHistory.ts");

test("offset excludes the requested trailing buckets without shortening the forecast horizon", () => {
  const values = [10, 11, 12, 13, 14, 2, 1];
  for (let offset = 0; offset <= 5; offset++) {
    const result = prepareForecastHistory(values, offset, 7 * 60, 3 * 60, 60);
    assert.deepEqual(result.history, values.slice(0, values.length - offset));
    assert.equal(result.bucketMs, 60);
    assert.equal(result.forecastBuckets, 3 + offset);
    assert.equal(result.history.length + result.forecastBuckets, 10);
  }
});

test("offset applies to returned buckets before invalid values are removed", () => {
  const result = prepareForecastHistory([10, 11, 12, NaN, 1], 2, 4 * 60, 3 * 60, 60);
  assert.deepEqual(result.history, [10, 11, 12]);
  assert.equal(result.excludedPoints, 1);
  assert.equal(result.forecastBuckets, 4);
});

test("no forecast is generated when fewer than two usable points remain", () => {
  assert.equal(prepareForecastHistory([5, 6, 7], 2, 180, 180, 60).forecastBuckets, 0);
  assert.equal(prepareForecastHistory([5, 6], 5, 120, 180, 60).forecastBuckets, 0);
  assert.equal(prepareForecastHistory([], 1, 120, 180, 60).forecastBuckets, 0);
});
