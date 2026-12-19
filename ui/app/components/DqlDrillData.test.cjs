const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

function executorWithResult(grail, requests = []) {
  const filename = path.join(__dirname, "DqlDrillData.ts");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = (id) => id === "@dynatrace-sdk/client-query" ? {
    queryExecutionClient: { queryExecute: async request => { requests.push(request); return { state: "SUCCEEDED", result: { records: [{ value: 1 }], metadata: { grail } } }; } },
  } : id === "./HistoryChunkRetry" ? require("./HistoryChunkRetry.ts") : {};
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
  return loaded.exports;
}

test("complete-evidence queries reject sampling and truncation rather than reporting false absence", async () => {
  for (const metadata of [
    { sampled: true },
    { notifications: [{ severity: "INFO", notificationType: "RESULT_TRUNCATED" }] },
    { notifications: [{ severity: "WARN", message: "Incomplete scan" }] },
  ]) await assert.rejects(executorWithResult(metadata).executeDetailQuery("query", true), /completeness/);
});

test("complete results remain usable and other drill-downs preserve existing warning behavior", async () => {
  assert.deepEqual(await executorWithResult({ sampled: false }).executeDetailQuery("query", true), [{ value: 1 }]);
  assert.deepEqual(await executorWithResult({ sampled: true }).executeDetailQuery("query"), [{ value: 1 }]);
});

test("only scan-limit completeness failures are marked retryable", async () => {
  const { HistoryScanLimitError } = require("./HistoryChunkRetry.ts");
  const scan = { severity: "WARN", message: 'Your execution was stopped after 500 gigabytes of data were scanned. Use the "scanLimitGBytes" parameter in the fetch command to adjust the limit.' };
  await assert.rejects(executorWithResult({ notifications: [scan] }).executeDetailQuery("query", true), HistoryScanLimitError);
  await assert.rejects(executorWithResult({ notifications: [{ severity: "WARN", notificationType: "SCAN_LIMIT_EXCEEDED" }] }).executeDetailQuery("query", true), HistoryScanLimitError);
  for (const grail of [{ sampled: true, notifications: [scan] }, { notifications: [scan, { severity: "WARN", message: "Other warning" }] }]) {
    await assert.rejects(executorWithResult(grail).executeDetailQuery("query", true), error => error instanceof Error && !(error instanceof HistoryScanLimitError));
  }
});

test("detail queries retain a segment and variable snapshot across later requests", async () => {
  const requests = [];
  const { createDetailQuery } = executorWithResult({}, requests);
  const segments = [{ id: "segment-a", variables: [{ name: "environment", values: ["production"] }] }];
  const first = createDetailQuery(segments);
  segments[0].variables[0].values[0] = "staging";
  segments.push({ id: "segment-b" });
  const second = createDetailQuery(segments);
  await first("first");
  await second("second");
  await first("later");
  await createDetailQuery([])("unfiltered");
  assert.deepEqual(requests[0].body.filterSegments, [{ id: "segment-a", variables: [{ name: "environment", values: ["production"] }] }]);
  assert.deepEqual(requests[2].body.filterSegments, requests[0].body.filterSegments);
  assert.deepEqual(requests[1].body.filterSegments, segments);
  assert.equal("filterSegments" in requests[3].body, false);
});

test("30-day normalized error history runs as bounded daily queries", async () => {
  const filename = path.join(__dirname, "DqlDrillData.ts");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  const queries = [];
  loaded.require = id => id === "@dynatrace-sdk/client-query" ? {
    queryExecutionClient: { queryExecute: async ({ body: { query } }) => {
      queries.push(query);
      const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
      const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
      return { state: "SUCCEEDED", result: { records: [{
        timeframe: { start: from, end: to },
        value: Array((Date.parse(to) - Date.parse(from)) / 3600000).fill(0.25),
      }] } };
    } },
  } : id === "./HistoryChunkRetry" ? require("./HistoryChunkRetry.ts") : require(path.resolve(__dirname, `${id}.ts`));
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
  const metric = require("../constants.ts").DEFAULT_HEAT_METRICS.digital.find(item => item.label === "Errors per Active Session-Minute");
  const end = Date.parse("2026-12-19T12:00:00Z");
  const history = await loaded.exports.getDqlHistory({
    metric, row: "EasyTrade", mobileSession: false,
    from: JSON.stringify(new Date(end - 30 * 86400000).toISOString()),
    to: JSON.stringify(new Date(end).toISOString()),
  }, 30, 60);
  assert.equal(queries.length, 30);
  assert.ok(queries.every(query => !query.includes("| append [")));
  assert.ok(queries.every(query => (Date.parse(JSON.parse(query.match(/to:("[^"]+")/)[1])) - Date.parse(JSON.parse(query.match(/from:("[^"]+")/)[1]))) <= 86400000));
  assert.equal(history.values.length, 720);
  assert.ok(history.values.every(value => value === 0.25));
});
