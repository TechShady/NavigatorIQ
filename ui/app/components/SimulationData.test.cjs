const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

function loadData(executeDetailQuery, fetchDeepDiveSeriesRange) {
  const filename = path.join(__dirname, "SimulationData.ts");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => id === "./DqlDrillData" ? { executeDetailQuery }
    : id === "./DeepDiveData" ? { fetchDeepDiveSeriesRange }
    : require(path.resolve(__dirname, `${id}.ts`));
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
  return loaded.exports;
}

const service = {
  metric: { label: "Error Rate", metricKey: "dt.service.request.failure_count", denominatorKey: "dt.service.request.count", type: "ratio", aggregation: "sum", displayUnit: "pct" },
  target: { label: "Checkout", entityField: "dt.smartscape.service", entityId: "SERVICE-ABC", dimensionField: "dt.smartscape.service", dimensionValue: "SERVICE-ABC", dimensionSource: "dt.smartscape.service" },
};

test("service and host traffic histories stay scoped and aligned with the selected row", async () => {
  const calls = [];
  const data = loadData(() => { throw new Error("unexpected query"); }, async (metrics, target, from, to, interval) => {
    calls.push({ metric: metrics[0], target, from, to, interval });
    return { errors: [], series: [{ scope: "Dimension: selected", values: Array((to - from) / interval).fill(10) }] };
  });
  const history = await data.fetchSimulationHistory(service, 30);
  assert.equal(history.trafficLabel, "Service requests per hour");
  assert.equal(history.traffic.length, 30 * 24);
  assert.equal(history.endMs, Math.floor(Date.now() / 3600000) * 3600000);
  assert.equal(calls[1].metric.metricKey, "dt.service.request.count");
  assert.deepEqual(calls[0].target, calls[1].target);
  assert.equal(calls[0].from, calls[1].from);
  assert.equal(calls[0].to, calls[1].to);
  assert.equal(calls[0].interval, 3600000);
  const host = { ...service, metric: { label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg", displayUnit: "pct" },
    target: { label: "Host", entityField: "dt.smartscape.host", dimensionField: "dt.smartscape.host", dimensionValue: "HOST-ABC", dimensionSource: "dt.smartscape.host" } };
  assert.match((await data.fetchSimulationHistory(host, 60)).trafficLabel, /network proxy/);
  assert.equal(calls.at(-1).metric.metricKey, "dt.host.net.nic.bytes_rx");
  assert.equal(calls.at(-1).metric.aggregation, "sum");
  assert.deepEqual(calls.at(-1).target, host.target);
  assert.equal(calls.at(-1).to - calls.at(-1).from, 60 * 86400000);
  assert.equal(data.automaticTraffic({ ...host, metric: { ...host.metric, metricKey: "dt.host.net.nic.bytes_rx" } }), undefined);
});

test("DBA and Network simulations use distinct row-scoped traffic proxies", async () => {
  const { DEFAULT_HEAT_METRICS } = require("../constants.ts");
  const queries = [], calls = [];
  const data = loadData(async query => {
    queries.push(query);
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: Array((Date.parse(to) - Date.parse(from)) / 3600000).fill(3) }];
  }, async (metrics, target, from, to, interval, serial, maxBuckets) => {
    calls.push({ metric: metrics[0], target, maxBuckets });
    return { errors: [], series: [{ scope: "Configured row: selected", values: Array((to - from) / interval).fill(2) }] };
  });
  const metric = DEFAULT_HEAT_METRICS.dba[1];
  const row = 'postgresql / "products"';
  for (const candidate of DEFAULT_HEAT_METRICS.dba) {
    assert.match(data.automaticTraffic({ metric: candidate, target: { row, dimensions: candidate.dimensionConfig.dimensions } }), /distinct observed database traces/i);
  }
  for (const candidate of DEFAULT_HEAT_METRICS.network) {
    assert.match(data.automaticTraffic({ metric: candidate, target: { entityId: "HOST-0000000000000001", entityField: "dt.smartscape.host" } }), /host NIC received bytes/i);
  }
  const dba = { metric, target: { label: row, row, dimensions: metric.dimensionConfig.dimensions } };
  const history = await data.fetchSimulationHistory(dba, 30);
  assert.match(history.trafficLabel, /distinct observed database traces/i);
  assert.equal(queries.length, 30);
  assert.ok(queries.every(query => query.includes(`== ${JSON.stringify(row)}`)));
  assert.ok(queries.every(query => query.includes("countDistinctExact(trace.id)") && query.includes("isNotNull(trace.id)")));
  assert.equal(calls[0].maxBuckets, 24);
  assert.equal(data.automaticTraffic({ ...dba, metric: { ...metric, drilldownQuery: "custom" } }), undefined);
  calls.length = 0;
  const networkMetric = DEFAULT_HEAT_METRICS.network[1];
  const network = { metric: networkMetric, target: { label: "Host", row: "Host", dimensions: networkMetric.dimensionConfig.dimensions, entityId: "HOST-0000000000000001", entityField: "dt.smartscape.host" } };
  const hostHistory = await data.fetchSimulationHistory(network, 30);
  assert.match(hostHistory.trafficLabel, /Host NIC received bytes/);
  assert.equal(calls[1].metric.metricKey, "dt.host.net.nic.bytes_rx");
  assert.equal(calls[1].target.entityId, network.target.entityId);
  assert.notEqual(calls[1].metric.metricKey, networkMetric.metricKey);
});

test("metric and traffic histories load concurrently without changing their scope", async () => {
  const pending = [];
  const data = loadData(() => { throw new Error("unexpected query"); }, (metrics, target, from, to, interval) => new Promise(resolve => {
    pending.push({ metric: metrics[0].metricKey, target, resolve: () => resolve({
      errors: [], series: [{ scope: "Dimension: selected", values: Array((to - from) / interval).fill(10) }],
    }) });
  }));
  const history = data.fetchSimulationHistory(service, 30);
  assert.deepEqual(pending.map(item => item.metric), ["dt.service.request.failure_count", "dt.service.request.count"]);
  pending.forEach(item => item.resolve());
  const result = await history;
  assert.equal(result.values.length, 720);
  assert.equal(result.traffic.length, 720);
});

test("an obsolete simulation stops requesting additional history chunks", async () => {
  let current = true;
  let calls = 0;
  let resolveQuery;
  const data = loadData(() => {
    calls++;
    return new Promise(resolve => { resolveQuery = resolve; });
  }, async (_metrics, _target, from, to) => ({
    errors: [], series: [{ scope: "Dimension: selected", values: Array((to - from) / 3600000).fill(1) }],
  }));
  const frontend = { metric: { label: "LCP", metricKey: "dt.frontend.web.page.largest_contentful_paint", aggregation: "avg" },
    target: { label: "Page", dimensionSource: "dt.smartscape.frontend", dimensionField: "page.name", dimensionValue: "/home" } };
  const history = data.fetchSimulationHistory(frontend, 30, undefined, () => current);
  current = false;
  resolveQuery([]);
  await assert.rejects(history, /canceled/);
  assert.equal(calls, 1);
});

test("custom traffic requires a row and all timeframe placeholders, and refuses persona-wide metric history", async () => {
  const queries = [];
  const data = loadData(async query => {
    queries.push(query);
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: Array((Date.parse(to) - Date.parse(from)) / 3600000).fill(3) }];
  }, async (_metrics, _target, from, to) => ({ errors: [], series: [{ scope: "Dimension: selected", values: Array((to - from) / 3600000).fill(1) }] }));
  const template = 'fetch logs, from:${from}, to:${to}\n| filter host == ${row}\n| makeTimeseries value=count(), interval:${interval}';
  const result = await data.fetchSimulationHistory(service, 90, template);
  assert.equal(result.traffic[0], 3);
  assert.equal(result.traffic.length, 90 * 24);
  assert.equal(queries.length, 2);
  assert.equal(JSON.parse(queries[0].match(/to:("[^"]+")/)[1]), JSON.parse(queries[1].match(/from:("[^"]+")/)[1]));
  assert.match(queries[0], /host == "SERVICE-ABC"/);
  assert.match(queries[0], /interval:1h/);
  await assert.rejects(data.fetchSimulationHistory(service, 30, "fetch logs"), /must include/);
  const unsafe = loadData(() => [], async () => ({ errors: [], series: [{ scope: "Persona-wide (entity history unavailable)", values: [1] }] }));
  await assert.rejects(unsafe.fetchSimulationHistory(service, 30), /row-scoped metric history/);
});

test("mobile sessions and frontend proxies preserve application and dimension filters", async () => {
  const queries = [];
  const historyCalls = [];
  const data = loadData(async query => {
    queries.push(query);
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: Array((Date.parse(to) - Date.parse(from)) / 3600000).fill(4) }];
  }, async (_metrics, _target, from, to, interval, serial, maxBuckets) => {
    historyCalls.push({ from, to, interval, serial, maxBuckets });
    return { errors: [], series: [{ scope: "Configured row: App", values: Array((to - from) / 3600000).fill(1) }] };
  });
  const mobile = { metric: { label: "Crashes", metricKey: "", type: "dql", aggregation: "sum", drilldownHistoryQuery: "configured" },
    target: { label: "App", row: "App", dimensions: "frontend.name" }, mobileSession: true };
  const mobileHistory = await data.fetchSimulationHistory(mobile, 60);
  assert.match(mobileHistory.trafficLabel, /session starts/);
  assert.equal(mobileHistory.endMs, Math.floor((Date.now() - 2 * 3600000) / 3600000) * 3600000);
  assert.equal(mobileHistory.traffic.length, 60 * 24);
  assert.equal(queries.length, 2);
  assert.match(queries.at(-1), /frontend\.name == "App"/);
  assert.match(queries.at(-1), /dt\.rum\.application\.type == "mobile"/);
  const frontend = { metric: { label: "LCP", metricKey: "dt.frontend.web.page.largest_contentful_paint", aggregation: "avg", appScope: "App" },
    target: { label: "Page", dimensionSource: "dt.smartscape.frontend", dimensionField: "page.name", dimensionValue: "/home" } };
  queries.length = 0;
  const frontendHistory = await data.fetchSimulationHistory(frontend, 90);
  assert.equal(historyCalls.at(-1).maxBuckets, 24);
  assert.equal(historyCalls.at(-1).serial, true);
  assert.equal(queries.length, 90);
  assert.equal(frontendHistory.traffic.length, 2160);
  for (let i = 0; i < queries.length; i++) {
    const from = Date.parse(JSON.parse(queries[i].match(/from:("[^"]+")/)[1]));
    const to = Date.parse(JSON.parse(queries[i].match(/to:("[^"]+")/)[1]));
    assert.equal(to - from, 86400000);
    if (i) assert.equal(from, Date.parse(JSON.parse(queries[i - 1].match(/to:("[^"]+")/)[1])));
  }
  assert.match(queries.at(-1), /frontend\.name == "App"/);
  assert.match(queries.at(-1), /== "\/home"/);
  assert.equal(data.automaticTraffic({ ...mobile, metric: { ...mobile.metric, label: "Sessions" } }), undefined);
});

test("frontend simulation rejects an incomplete traffic chunk", async () => {
  let calls = 0;
  const data = loadData(async () => {
    if (++calls === 2) throw new Error("Query completeness could not be established");
    return [];
  }, async (_metrics, _target, from, to) => ({ errors: [], series: [{ scope: "Dimension: selected", values: Array((to - from) / 3600000).fill(1) }] }));
  const frontend = { metric: { label: "LCP", metricKey: "dt.frontend.web.page.largest_contentful_paint", aggregation: "avg" },
    target: { label: "Page", dimensionSource: "dt.smartscape.frontend", dimensionField: "page.name", dimensionValue: "/home" } };
  await assert.rejects(data.fetchSimulationHistory(frontend, 30), /completeness/);
  assert.equal(calls, 2);
});

test("frontend simulation splits only scan-limited traffic windows and preserves hourly alignment", async () => {
  const { HistoryScanLimitError } = require("./HistoryChunkRetry.ts");
  const calls = [];
  const data = loadData(async query => {
    const from = Date.parse(JSON.parse(query.match(/from:("[^"]+")/)[1]));
    const to = Date.parse(JSON.parse(query.match(/to:("[^"]+")/)[1]));
    calls.push({ from, to });
    if (to - from > 12 * 3600000) throw new HistoryScanLimitError("scan limit");
    return [{ timeframe: { start: new Date(from).toISOString(), end: new Date(to).toISOString() }, value: Array.from({ length: (to - from) / 3600000 }, (_, i) => (from / 3600000) + i) }];
  }, async (_metrics, _target, from, to, interval, serial, maxBuckets, shouldContinue, adaptive) => {
    assert.equal(adaptive, true);
    return { errors: [], series: [{ scope: "Dimension: selected", values: Array((to - from) / interval).fill(1) }] };
  });
  const frontend = { metric: { label: "Errors", metricKey: "dt.frontend.error.count", aggregation: "sum" },
    target: { label: "App", dimensionSource: "dt.smartscape.frontend", dimensionField: "frontend.name", dimensionValue: "App" } };
  const history = await data.fetchSimulationHistory(frontend, 30);
  assert.equal(calls.length, 90);
  assert.deepEqual(calls.slice(0, 3).map(call => (call.to - call.from) / 3600000), [24, 12, 12]);
  assert.equal(history.traffic.length, 720);
  assert.deepEqual(history.traffic, Array.from({ length: 720 }, (_, i) => history.startMs / 3600000 + i));
});

test("simulation stops on one-hour scan limits and does not retry unrelated errors", async () => {
  const { HistoryScanLimitError } = require("./HistoryChunkRetry.ts");
  const frontend = { metric: { label: "Errors", metricKey: "dt.frontend.error.count", aggregation: "sum" },
    target: { label: "App", dimensionSource: "dt.smartscape.frontend", dimensionField: "frontend.name", dimensionValue: "App" } };
  const history = async (_metrics, _target, from, to) => ({ errors: [], series: [{ scope: "Dimension: selected", values: Array((to - from) / 3600000).fill(1) }] });
  let calls = 0;
  const limited = loadData(async () => { calls++; throw new HistoryScanLimitError("scan limit"); }, history);
  await assert.rejects(limited.fetchSimulationHistory(frontend, 30), /single history bucket/);
  assert.ok(calls <= 6);
  calls = 0;
  const denied = loadData(async () => { calls++; throw new Error("Access denied"); }, history);
  await assert.rejects(denied.fetchSimulationHistory(frontend, 30), /Access denied/);
  assert.equal(calls, 1);
});

test("scan-limit retries split odd windows on bucket boundaries and stop when canceled", async () => {
  const { HistoryScanLimitError, fetchAdaptiveHistoryChunk } = require("./HistoryChunkRetry.ts");
  const bucket = 3600000, calls = [];
  const chunks = await fetchAdaptiveHistoryChunk({ startMs: 0, endMs: 5 * bucket }, bucket, async window => {
    calls.push(window);
    if (window.endMs - window.startMs > 2 * bucket) throw new HistoryScanLimitError("scan limit");
    return window;
  }, () => true);
  assert.deepEqual(chunks, [
    { startMs: 0, endMs: 2 * bucket }, { startMs: 2 * bucket, endMs: 3 * bucket }, { startMs: 3 * bucket, endMs: 5 * bucket },
  ]);
  assert.equal(calls.length, 5);
  let current = true, attempts = 0;
  await assert.rejects(fetchAdaptiveHistoryChunk({ startMs: 0, endMs: 24 * bucket }, bucket, async () => {
    attempts++;
    current = false;
    throw new HistoryScanLimitError("scan limit");
  }, () => current), /canceled/);
  assert.equal(attempts, 1);
});
