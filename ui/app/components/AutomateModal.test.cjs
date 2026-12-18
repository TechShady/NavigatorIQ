const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

const filename = path.join(__dirname, "AutomateModal.tsx");
const loaded = new Module(filename, module);
loaded.filename = filename;
const dependencies = {
  "./PopupWindow": {},
  "../queries": require("../queries.ts"),
};
loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText, filename);

test("automated metric queries preserve application scope for standard, ratio and custom metrics", () => {
  const { buildMetricDql } = loaded.exports;
  const appScope = 'App "A"';
  const metric = { label: "LCP", metricKey: "dt.frontend.lcp", aggregation: "avg", appScope };
  const filter = `filter:frontend.name == ${JSON.stringify(appScope)}`;
  assert.ok(buildMetricDql(metric).includes(filter));
  assert.ok(buildMetricDql({ ...metric, type: "ratio", denominatorKey: "dt.frontend.total" }).includes(filter));
  const rum = { ...metric, metricKey: "", type: "dql", dqlQuery: "fetch user.events, from:${from}, to:${to}\n| makeTimeseries value=count(), interval:${interval}" };
  assert.ok(buildMetricDql(rum).includes(`| filter frontend.name == ${JSON.stringify(appScope)}`));
  const business = { ...rum, appFilterField: "event.provider", appFilterValue: "shop.web", dqlQuery: rum.dqlQuery.replace("user.events", "bizevents") };
  assert.ok(buildMetricDql(business).includes('| filter event.provider == "shop.web"'));
  assert.doesNotMatch(buildMetricDql({ ...metric, appScope: undefined }), /filter:frontend\.name/);
});
