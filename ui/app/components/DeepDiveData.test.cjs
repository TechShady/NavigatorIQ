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
const smartTarget = { ...target, entityField: "dt.smartscape.service" };

test("chunked history consistently uses the supplied scoped executor", async () => {
  const { fetchDeepDiveSeriesRange } = dataWithQuery(async () => { throw new Error("Unscoped query used"); });
  const queries = [];
  const scoped = async query => {
    queries.push(query);
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: Array((Date.parse(to) - Date.parse(from)) / bucketMs).fill(1) }];
  };
  const metric = { label: "Latency", metricKey: "dt.service.request.response_time", aggregation: "avg" };
  const result = await fetchDeepDiveSeriesRange([metric], target, endMs - 72 * bucketMs, endMs, bucketMs, true, 24, undefined, false, scoped);
  assert.deepEqual(result.errors, []);
  assert.equal(queries.length, 3);
  assert.equal(result.series[0].values.length, 72);
});

test("30-day normalized error Deep Dive uses bounded daily queries, not a large append pipeline", async () => {
  const calls = [];
  const { fetchDeepDiveSeriesRange } = dataWithQuery(async query => {
    calls.push(query);
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: Array((Date.parse(to) - Date.parse(from)) / bucketMs).fill(0.25) }];
  });
  const metric = require("../constants.ts").DEFAULT_HEAT_METRICS.digital.find(item => item.label === "Errors per Active Session-Minute");
  const row = { label: "EasyTrade", row: "EasyTrade", dimensions: "frontend.name" };
  const result = await fetchDeepDiveSeriesRange([metric], row, startMs, endMs, bucketMs);
  assert.deepEqual(result.errors, []);
  assert.equal(result.series[0].values.length, 720);
  assert.equal(calls.length, 30);
  assert.ok(calls.every(query => !query.includes("| append [")));
  assert.ok(calls.every(query => (Date.parse(JSON.parse(query.match(/to:("[^"]+")/)[1])) - Date.parse(JSON.parse(query.match(/from:("[^"]+")/)[1]))) <= 86400000));
  assert.ok(result.series[0].values.every(value => value === 0.25));
});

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

test("shorter history chunks remain aligned and incomplete query errors are surfaced", async () => {
  const calls = [];
  let fail = false;
  const { fetchDeepDiveSeriesRange } = dataWithQuery(async (query, complete) => {
    assert.equal(complete, true);
    const from = Date.parse(JSON.parse(query.match(/from:("[^"]+")/)[1]));
    const to = Date.parse(JSON.parse(query.match(/to:("[^"]+")/)[1]));
    calls.push({ from, to });
    if (fail && calls.length === 2) throw new Error("Query completeness could not be established");
    return [{ timeframe: { start: new Date(from).toISOString(), end: new Date(to).toISOString() }, value: Array((to - from) / bucketMs).fill(calls.length) }];
  });
  const metric = { label: "Latency", metricKey: "dt.service.request.response_time", aggregation: "avg" };
  const start = endMs - 72 * bucketMs;
  const result = await fetchDeepDiveSeriesRange([metric], target, start, endMs, bucketMs, true, 24);
  assert.deepEqual(result.errors, []);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.to - call.from === 24 * bucketMs));
  assert.equal(calls[0].to, calls[1].from);
  assert.deepEqual([result.series[0].values[0], result.series[0].values[24], result.series[0].values[48]], [1, 2, 3]);
  calls.length = 0;
  fail = true;
  const incomplete = await fetchDeepDiveSeriesRange([metric], target, start, endMs, bucketMs, true, 24);
  assert.equal(incomplete.series.length, 0);
  assert.match(incomplete.errors[0], /completeness/);
});

test("simulation metric history retries scan-limited windows without gaps or changing scope", async () => {
  const { HistoryScanLimitError } = require("./HistoryChunkRetry.ts");
  const calls = [];
  const { fetchDeepDiveSeriesRange } = dataWithQuery(async query => {
    const from = Date.parse(JSON.parse(query.match(/from:("[^"]+")/)[1]));
    const to = Date.parse(JSON.parse(query.match(/to:("[^"]+")/)[1]));
    calls.push({ from, to });
    if (to - from > 12 * bucketMs) throw new HistoryScanLimitError("scan limit");
    return [{ timeframe: { start: new Date(from).toISOString(), end: new Date(to).toISOString() }, value: Array((to - from) / bucketMs).fill((from - startMs) / bucketMs) }];
  });
  const metric = { label: "Latency", metricKey: "dt.service.request.response_time", aggregation: "avg" };
  const result = await fetchDeepDiveSeriesRange([metric], target, startMs, startMs + 24 * bucketMs, bucketMs, true, 24, () => true, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(calls.map(call => (call.to - call.from) / bucketMs), [24, 12, 12]);
  assert.deepEqual(result.series[0].values, [...Array(12).fill(0), ...Array(12).fill(12)]);
  assert.equal(result.series[0].scope, "Entity: Checkout");
});

test("canceled serial history does not start another chunk", async () => {
  let current = true;
  let calls = 0;
  const { fetchDeepDiveSeriesRange } = dataWithQuery(async () => {
    calls++;
    current = false;
    return [];
  });
  const metric = { label: "Latency", metricKey: "dt.service.request.response_time", aggregation: "avg" };
  const result = await fetchDeepDiveSeriesRange([metric], target, endMs - 72 * bucketMs, endMs, bucketMs, true, 24, () => current);
  assert.equal(calls, 1);
  assert.match(result.errors[0], /canceled/);
});

test("all built-in DBA and Network metrics load row-scoped histories for Deep Dive", async () => {
  const { resolvePersonaHeatMetrics } = require("../constants.ts");
  const calls = [];
  const { fetchDeepDiveSeriesRange } = dataWithQuery(async query => {
    calls.push(query);
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: [1, null, 3] }];
  });
  for (const persona of ["dba", "network"]) {
    const metrics = resolvePersonaHeatMetrics(persona);
    const row = persona === "dba" ? "postgresql / products" : "host [HOST-123]";
    const result = await fetchDeepDiveSeriesRange(metrics, { label: row, row, dimensions: metrics[0].dimensionConfig.dimensions }, endMs - 3 * bucketMs, endMs, bucketMs);
    assert.deepEqual(result.errors, []);
    assert.equal(result.series.length, metrics.length);
    for (const series of result.series) {
      assert.match(series.scope, /^Configured row:/);
      assert.deepEqual(series.values, [1, null, 3]);
    }
    assert.ok(calls.splice(0).every(query => query.includes(`== ${JSON.stringify(row)}`)));
  }
});

test("DBA and Network detail panels consume scoped history and dimension results", async () => {
  const { resolvePersonaHeatMetrics } = require("../constants.ts");
  const calls = [];
  const filename = path.join(__dirname, "DqlDrillData.ts");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => id === "@dynatrace-sdk/client-query" ? {
    queryExecutionClient: {
      queryExecute: async ({ body: { query } }) => {
        calls.push(query);
        const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
        const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
        const records = query.includes("interval:60m")
          ? [{ timeframe: { start: from, end: to }, value: Array(168).fill(2) }]
          : [{ country: "First", os: "Second", value: 3 }];
        return { state: "SUCCEEDED", result: { records } };
      },
    },
  } : require(path.resolve(__dirname, `${id}.ts`));
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
  for (const persona of ["dba", "network"]) {
    for (const metric of resolvePersonaHeatMetrics(persona)) {
      const row = persona === "dba" ? "postgresql / products" : "host [HOST-123]";
      const ctx = { metric, row, mobileSession: false, from: '"2026-01-01T00:00:00Z"', to: '"2026-01-02T00:00:00Z"' };
      const history = await loaded.exports.getDqlHistory(ctx, 7, 60);
      assert.equal(history.values.length, 168);
      assert.ok(history.values.every(value => value === 2));
      assert.deepEqual(await loaded.exports.getDqlDimensions(ctx), [{ country: "First", os: "Second", value: 3 }]);
      assert.ok(calls.splice(0).every(query => query.includes(`== ${JSON.stringify(row)}`)));
    }
  }
});

test("context scopes topology to the selected bucket and preserves successful impact if another capability fails", async () => {
  const calls = [];
  const { fetchDeepDiveContext } = dataWithQuery(async (query, complete) => {
    calls.push(query);
    assert.equal(complete, true);
    if (query.startsWith("smartscapeEdges")) return [];
    if (query.startsWith("fetch dt.davis.problems")) return [];
    assert.match(query, /filter toString\(dt.smartscape.service\) == "SERVICE-ABCDEF0123456789"/);
    if (query.includes("failure_count")) throw new Error("Failure metric access denied");
    const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
    const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
    return [{ timeframe: { start: from, end: to }, value: Array((Date.parse(to) - Date.parse(from)) / bucketMs).fill(2) }];
  });
  const result = await fetchDeepDiveContext([], [], smartTarget, startMs, endMs, bucketMs, 10);
  assert.equal(result.topologyStartMs, startMs + 10 * bucketMs);
  assert.match(calls[0], new RegExp(new Date(startMs + 10 * bucketMs).toISOString().replaceAll(".", "\\.")));
  assert.match(calls[1], /sort timestamp desc\n\| dedup event.id\n\| filter in\(toSmartscapeId\("SERVICE-ABCDEF0123456789"\), smartscape.affected_entity.ids\)/);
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
  const result = await fetchDeepDiveContext([], [], smartTarget, startMs, endMs, bucketMs, 10);
  for (const evidence of [result.topology, result.problems, result.impact]) {
    assert.equal(evidence.status, "error");
    assert.match(evidence.reason, /403 forbidden/);
  }
});

test("legacy entity IDs are not passed to Smartscape topology", async () => {
  const calls = [];
  const { fetchDeepDiveContext } = dataWithQuery(async query => {
    calls.push(query);
    if (query.startsWith("fetch dt.davis.problems")) return [];
    throw new Error("History unavailable");
  });
  const result = await fetchDeepDiveContext([], [], target, startMs, endMs, bucketMs, 10);
  assert.equal(result.topology.status, "unavailable");
  assert.match(result.topology.reason, /classic entity ID/);
  assert.ok(calls.every(query => !query.startsWith("smartscapeEdges")));
  assert.match(calls[0], /affected_entity_ids/);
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
  const traffic = { label: "Host NIC received bytes", metricKey: "dt.host.net.nic.bytes_rx", aggregation: "sum" };
  await fetchDeepDiveSeries([traffic], hostTarget, endMs, bucketMs, 1);
  assert.match(calls.at(-1), /value=sum\(dt\.host\.net\.nic\.bytes_rx\)/);
  assert.match(calls.at(-1), /by:\{dt\.entity\.host\}/);
  assert.match(calls.at(-1), /filter toString\(dt\.entity\.host\) == "HOST-1234567890123456"/);
});
