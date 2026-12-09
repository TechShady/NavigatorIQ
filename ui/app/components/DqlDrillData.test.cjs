const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

function executorWithResult(grail) {
  const filename = path.join(__dirname, "DqlDrillData.ts");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = (id) => id === "@dynatrace-sdk/client-query" ? {
    queryExecutionClient: { queryExecute: async () => ({ state: "SUCCEEDED", result: { records: [{ value: 1 }], metadata: { grail } } }) },
  } : {};
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
  return loaded.exports.executeDetailQuery;
}

test("complete-evidence queries reject sampling and truncation rather than reporting false absence", async () => {
  for (const metadata of [
    { sampled: true },
    { notifications: [{ severity: "INFO", notificationType: "RESULT_TRUNCATED" }] },
    { notifications: [{ severity: "WARN", message: "Incomplete scan" }] },
  ]) await assert.rejects(executorWithResult(metadata)("query", true), /completeness/);
});

test("complete results remain usable and other drill-downs preserve existing warning behavior", async () => {
  assert.deepEqual(await executorWithResult({ sampled: false })("query", true), [{ value: 1 }]);
  assert.deepEqual(await executorWithResult({ sampled: true })("query"), [{ value: 1 }]);
});
