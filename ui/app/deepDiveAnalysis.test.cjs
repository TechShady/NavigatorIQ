const { test } = require("node:test");
const assert = require("node:assert/strict");
const { analyzeDeepDive, analyzeAllBucketPatterns, analyzePairLeading, deepDiveTimelineBins, parseDeepDiveChunk, selectDeepDiveCandidates } = require("./deepDiveAnalysis.ts");
const { dqlHistoryChunks } = require("./queries.ts");

test("episode precursor support counts onsets once and excludes onsets after gaps", () => {
  const series = [
    { label: "Primary", values: [10, 10, 0, 10, 10, null, 10, 0, 10, 0, 0, 0, 0, 0, 0, 0], scope: "entity" },
    { label: "Signal", values: [0, 10, 10, 0, 0, 10, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0], scope: "entity" },
  ];
  const lead = analyzeDeepDive(series, 0, 8, 0.75, 1).indicators[0];
  assert.equal(lead.count, 3);
  assert.equal(lead.episodeCount, 2);
  assert.equal(lead.episodeEligible, 2);
});

test("counts spike buckets and episodes without filling gaps", () => {
  const primary = { label: "LCP", values: [0, 0, 10, 10, null, 0, 10, 0, 0, 0], scope: "app" };
  const result = analyzeDeepDive([primary], 0, 2, 1, 2);
  assert.equal(result.valid, 9);
  assert.equal(result.elevated, 3);
  assert.equal(result.episodes, 2);
  assert.equal(result.longestEpisode, 2);
  assert.deepEqual(result.timeline, [false, false, true, true, null, false, true, false, false, false]);
});

test("timeline groups retain all spike, valid, and missing buckets", () => {
  const bins = deepDiveTimelineBins([true, null, false, true, null, null, false], 3);
  assert.deepEqual(bins, [
    { start: 0, end: 2, valid: 1, elevated: 1 },
    { start: 2, end: 4, valid: 2, elevated: 1 },
    { start: 4, end: 7, valid: 1, elevated: 0 },
  ]);
  assert.deepEqual(deepDiveTimelineBins([null], 120), [{ start: 0, end: 1, valid: 0, elevated: 0 }]);
  assert.deepEqual(deepDiveTimelineBins([], 120), []);
  assert.throws(() => deepDiveTimelineBins([true], 0), /positive integer/);
});

test("counts aligned metric pairs and preceding signals with comparable denominators", () => {
  const series = [
    { label: "LCP", values: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0], scope: "app" },
    { label: "TTFB", values: [0, 0, 0, 10, 0, 0, 0, 10, null, 0], scope: "app" },
    { label: "Errors", values: [0, 10, 0, 0, 0, 10, 0, 0, 0, 0], scope: "app" },
  ];
  const result = analyzeDeepDive(series, 0, 3, 1.5, 2);
  assert.equal(result.pairs.length, 1);
  assert.equal(result.pairs[0].count, 2);
  assert.equal(result.pairs[0].valid, 9);
  assert.equal(result.pairs[0].primaryCount, 2);
  assert.equal(result.pairs[0].indicators[0].label, "Errors");
  assert.equal(result.pairs[0].indicators[0].count, 2);
  assert.equal(result.pairs[0].indicators[0].episodeCount, 2);
  assert.equal(result.pairs[0].indicators[0].episodeEligible, 2);
  assert.equal(result.pairs[0].indicators[0].medianLeadBuckets, 2);
  const allBucketLead = analyzePairLeading(series, 0, 1, 1.5, 2);
  assert.equal(allBucketLead[0].label, "Errors");
  assert.equal(allBucketLead[0].count, 2);
  assert.equal(analyzeDeepDive(series, 0, 0, 1.5, 2).pairs.length, 0);
});

test("lower-is-worse metrics and missing current bucket do not create pairs", () => {
  const series = [
    { label: "Availability", inverted: true, values: [100, 100, 50, null, 100, 100], scope: "app" },
    { label: "Latency", values: [0, 0, 10, 10, 0, 0], scope: "app" },
  ];
  assert.equal(analyzeDeepDive(series, 0, 2, 1.3, 1).pairs.length, 1);
  const missing = analyzeDeepDive(series, 0, 3, 1.5, 1);
  assert.equal(missing.currentAvailable, false);
  assert.equal(missing.pairs.length, 0);
});

test("30-day five-minute history preserves 8640 aligned buckets and rejects changed resolution", () => {
  const bucketMs = 5 * 60000;
  const end = Date.parse("2026-12-01T00:00:00Z");
  const start = end - 30 * 86400000;
  const chunks = dqlHistoryChunks(start, end, bucketMs);
  const values = chunks.flatMap(chunk => {
    const count = (chunk.endMs - chunk.startMs) / bucketMs;
    return parseDeepDiveChunk([{ timeframe: { start: new Date(chunk.startMs), end: new Date(chunk.endMs) }, value: Array(count).fill(0) }], chunk.startMs, chunk.endMs, bucketMs);
  });
  assert.equal(values.length, 8640);
  assert.equal(dqlHistoryChunks(start, end, 3600000).reduce((total, chunk) => total + (chunk.endMs - chunk.startMs) / 3600000, 0), 720);
  assert.throws(() => parseDeepDiveChunk([{ timeframe: { start: new Date(start), end: new Date(start + 2 * bucketMs) }, value: [1] }], start, start + 2 * bucketMs, bucketMs), /resolution/);
});

test("timestamped histories retain gaps and reject duplicate buckets", () => {
  const start = Date.parse("2026-12-01T00:00:00Z");
  const end = start + 3 * 60000;
  const records = [{ slot: new Date(start), value: 0 }, { slot: new Date(start + 120000), value: 5 }];
  assert.deepEqual(parseDeepDiveChunk(records, start, end, 60000), [0, null, 5]);
  assert.throws(() => parseDeepDiveChunk([records[0], records[0]], start, end, 60000), /duplicate/);
});

test("main Deep Dive selects up to four highest peaks from distinct qualifying episodes", () => {
  const metric = { label: "Errors", metricKey: "x", aggregation: "sum" };
  const details = [0, 2, 4, 0, 3, 0, 2.5, 0, 5, 0, 1.5].map((score, bucketIndex) => ({
    bucketIndex, metrics: [{ label: "Errors", zScore: score }],
  }));
  assert.deepEqual(selectDeepDiveCandidates(details, [metric], 1.5).map(item => item.bucketIndex), [8, 2, 4, 6]);
  assert.deepEqual(selectDeepDiveCandidates(details.slice(0, 7), [metric], 1.5).map(item => item.bucketIndex), [2, 4, 6]);
  assert.deepEqual(selectDeepDiveCandidates(details.slice(0, 3), [metric], 1.5).map(item => item.bucketIndex), [2]);
  assert.deepEqual(selectDeepDiveCandidates(details, [metric], 6), []);
});

test("all-bucket patterns find recurring pairs and precursors outside the selected window", () => {
  const series = [
    { label: "Latency", values: [0, 10, 0, 10, 0, 10, 0, 0, null, 0], scope: "persona" },
    { label: "Errors", values: [0, 10, 0, 10, 0, 0, 0, 0, 10, 0], scope: "persona" },
    { label: "Traffic", values: [10, 0, 10, 0, 10, 0, 0, 0, 0, 0], scope: "persona", isTraffic: true },
  ];
  const result = analyzeAllBucketPatterns(series, 1, 1, 4, 8);
  const latency = result.metrics.find(metric => metric.label === "Latency");
  assert.equal(latency.valid, 9);
  assert.equal(latency.elevated, 3);
  assert.equal(latency.episodes, 3);
  assert.equal(latency.selectedValid, 4);
  assert.equal(latency.selectedElevated, 1);
  const lead = latency.indicators.find(indicator => indicator.label === "Traffic");
  assert.equal(lead.episodeCount, 3);
  assert.equal(lead.episodeEligible, 3);
  const pair = result.pairs[0];
  assert.deepEqual([pair.first, pair.second, pair.together, pair.valid, pair.episodes], ["Latency", "Errors", 2, 9, 2]);
  assert.equal(pair.lift, 3);
  assert.equal(result.metrics.some(metric => metric.label === "Traffic"), false);
  assert.throws(() => analyzeAllBucketPatterns(series, 1, 1, 0, 11), /aligned/);
});

test("all-bucket pairs use comparable data, split at gaps and respect inverted metrics", () => {
  const series = [
    { label: "Availability", inverted: true, values: [100, 50, null, 50, 100, 100, 100, 100], scope: "persona" },
    { label: "Errors", values: [0, 10, 10, 10, 0, null, 0, 0], scope: "persona" },
  ];
  const result = analyzeAllBucketPatterns(series, 1, 1, 0, 8);
  const pair = result.pairs[0];
  assert.deepEqual([pair.valid, pair.firstElevated, pair.secondElevated, pair.together, pair.episodes], [6, 2, 2, 2, 2]);
  assert.equal(pair.lift, 3);
  assert.equal(result.metrics.find(metric => metric.label === "Availability").selectedValid, 7);
});
