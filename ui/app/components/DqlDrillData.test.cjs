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
