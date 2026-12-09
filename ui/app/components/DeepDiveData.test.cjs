const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

function dataWithQuery(executeDetailQuery) {
  const filename = path.join(__dirname, "DeepDiveData.ts");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = (id) => {
    if (id === "./DqlDrillData") return { executeDetailQuery };
    return require(path.resolve(__dirname, `${id}.ts`));
  };
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  loaded._compile(compiled.outputText, filename);
  return loaded.exports;
}

const endMs = Date.parse("2026-12-01T00:00:00Z");
const bucketMs = 3600000;
const startMs = endMs - 30 * 86400000;
const target = { label: "Checkout", entityField: "dt.entity.service", entityId: "SERVICE-ABCDEF0123456789" };

test("saved watchpoint history queries only the requested post-save range and scope", async () => {
  const calls = [];
  const { fetchDeepDiveSeriesRange } = dataWithQuery(async (query, complete) => {
    calls.push(query);
    assert.equal(complete, true);
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: Array((Date.parse(to) - Date.parse(from)) / bucketMs).fill(2) }];
  });
  const metric = { label: "Latency", metricKey: "dt.service.request.response_time", aggregation: "avg" };
  const start = endMs - 3 * bucketMs;
  const result = await fetchDeepDiveSeriesRange([metric], target, start, endMs, bucketMs);
  assert.deepEqual(result.errors, []);
  assert.equal(result.startMs, start);
  assert.equal(result.series[0].values.length, 3);
  assert.equal(result.series[0].scope, "Entity: Checkout");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes(new Date(start).toISOString()));
  assert.match(calls[0], /filter toString\(dt\.entity\.service\) == "SERVICE-ABCDEF0123456789"/);
});

test("saved watchpoint history limits concurrent chunk queries", async () => {
  let active = 0, maximum = 0, calls = 0;
  const { fetchDeepDiveSeriesRange } = dataWithQuery(async query => {
    active++;
    maximum = Math.max(maximum, active);
    calls++;
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: Array((Date.parse(to) - Date.parse(from)) / bucketMs).fill(2) }];
  });
  const metrics = [
    { label: "Latency", metricKey: "dt.service.request.response_time", aggregation: "avg" },
    { label: "Requests", metricKey: "dt.service.request.count", aggregation: "sum" },
  ];
  const result = await fetchDeepDiveSeriesRange(metrics, target, endMs - 3000 * bucketMs, endMs, bucketMs, true);
  assert.deepEqual(result.errors, []);
  assert.equal(calls, 6);
  assert.ok(maximum <= 2);
});

test("context scopes topology to the selected bucket and preserves successful impact if another capability fails", async () => {
  const calls = [];
  const { fetchDeepDiveContext } = dataWithQuery(async (query, complete) => {
    calls.push(query);
    assert.equal(complete, true);
    if (query.startsWith("smartscapeEdges")) return [];
    if (query.startsWith("fetch dt.davis.problems")) return [];
    assert.match(query, /filter toString\(dt.entity.service\) == "SERVICE-ABCDEF0123456789"/);
    if (query.includes("failure_count")) throw new Error("Failure metric access denied");
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: Array((Date.parse(to) - Date.parse(from)) / bucketMs).fill(2) }];
  });
  const result = await fetchDeepDiveContext([], [], target, startMs, endMs, bucketMs, 10);
  assert.equal(result.topologyStartMs, startMs + 10 * bucketMs);
  assert.match(calls[0], new RegExp(new Date(startMs + 10 * bucketMs).toISOString().replaceAll(".", "\\.")));
  assert.match(calls[1], /sort timestamp desc\n\| dedup event.id\n\| filter in\("SERVICE-ABCDEF0123456789", affected_entity_ids\)/);
  assert.equal(result.impact.status, "available");
  assert.equal(result.impact.data[0].label, "Service requests");
  assert.equal(result.impact.data[0].values.length, 720);
  assert.match(result.impactErrors[0], /access denied/);
});

test("missing entity identities do not trigger environment-wide context queries", async () => {
  const { fetchDeepDiveContext } = dataWithQuery(async () => { throw new Error("Unexpected query"); });
  const result = await fetchDeepDiveContext([], [], { label: "Checkout" }, startMs, endMs, bucketMs, 10);
  assert.equal(result.topology.status, "unavailable");
  assert.equal(result.problems.status, "unavailable");
  assert.equal(result.impact.status, "unavailable");
});

test("context permission errors stay visible and are not represented as empty evidence", async () => {
  const { fetchDeepDiveContext } = dataWithQuery(async () => { throw new Error("403 forbidden"); });
  const result = await fetchDeepDiveContext([], [], target, startMs, endMs, bucketMs, 10);
  for (const evidence of [result.topology, result.problems, result.impact]) {
    assert.equal(evidence.status, "error");
    assert.match(evidence.reason, /403 forbidden/);
  }
});

test("Deep Dive history follows the selected dimension without inventing an entity identity", async () => {
  const calls = [];
  const { fetchDeepDiveSeries } = dataWithQuery(async query => {
    calls.push(query);
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: Array((Date.parse(to) - Date.parse(from)) / bucketMs).fill(2) }];
  });
  const page = { label: "page.name: /checkout", dimensionSource: "dt.smartscape.frontend", dimensionField: "page.name", dimensionValue: "/checkout" };
  const frontend = { label: "Duration", metricKey: "dt.frontend.user_action.duration", aggregation: "avg" };
  const result = await fetchDeepDiveSeries([frontend], page, endMs, bucketMs, 1);
  assert.deepEqual(result.errors, []);
  assert.match(result.series[0].scope, /Dimension: page\.name = \/checkout/);
  assert.match(calls[0], /isNotNull\(page\.name\).* == "\/checkout"/);
  assert.doesNotMatch(calls[0], /frontend\.name ==/);

  calls.length = 0;
  const endpoint = { label: "endpoint.name: /orders", dimensionSource: "dt.entity.service", dimensionField: "endpoint.name", dimensionValue: "/orders" };
  const service = { label: "Latency", metricKey: "dt.service.request.response_time", aggregation: "avg" };
  const host = { label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg" };
  const other = await fetchDeepDiveSeries([service, host], endpoint, endMs, bucketMs, 1);
  assert.deepEqual(other.errors, []);
  assert.match(calls[0], /by:\{endpoint\.name\}/);
  assert.match(calls[0], /filter toString\(endpoint\.name\) == "\/orders"/);
  assert.match(other.series[0].scope, /Dimension: endpoint\.name = \/orders/);
  assert.match(other.series[1].scope, /Persona-wide/);
  assert.doesNotMatch(calls[1], /endpoint\.name/);

  const hostTarget = { label: "Host", dimensionSource: "dt.entity.host", dimensionField: "dt.entity.host", dimensionValue: "HOST-1234567890123456" };
  const hostResult = await fetchDeepDiveSeries([host], hostTarget, endMs, bucketMs, 1);
  assert.equal(hostResult.series[0].scope, "Dimension: dt.entity.host = HOST-1234567890123456");
});
