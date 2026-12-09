const { test } = require("node:test");
const assert = require("node:assert/strict");
const { analyzeProblemBuckets } = require("./problemAssessment.ts");

test("compares heat around problem-opening buckets, not individual problems", () => {
  const events = analyzeProblemBuckets([0, 3, 0, 1, 0, 2, 0], [1, 3, 2, 1, 2, 1]);
  assert.deepEqual(events.map(({ index, count, change }) => ({ index, count, change })), [
    { index: 1, count: 3, change: "higher" },
    { index: 3, count: 1, change: "unchanged" },
    { index: 5, count: 2, change: "unavailable" },
  ]);
  assert.equal(analyzeProblemBuckets([0, 1, 0, 0], [3, 1, 0])[0].change, "lower");
});

test("unavailable neighbors, nonfinite scores, and mismatched lengths never appear neutral", () => {
  assert.equal(analyzeProblemBuckets([1, 0, 0, 1], [1, 2, 3])[0].change, "unavailable");
  assert.equal(analyzeProblemBuckets([0, 1, 0, 0], [NaN, 1, 2])[0].change, "unavailable");
  assert.equal(analyzeProblemBuckets([0, 1, 0], [1, 2, 3])[0].change, "unavailable");
  assert.deepEqual(analyzeProblemBuckets([0, 0], [1]), []);
});
