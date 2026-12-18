const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

function loadMetricBarAppearance() {
  const filename = path.join(__dirname, "HotnessAssist.tsx");
  const dependencies = {
    "./PopupWindow": {},
    "react-dom": { createPortal: () => null },
    "@dynatrace-sdk/app-environment": { getEnvironmentUrl: () => "" },
    "@dynatrace-sdk/react-hooks": { useUserAppState: () => undefined, useSetUserAppState: () => () => {} },
    "../hotnessData": { prepareHotnessData: () => ({}), hotnessTrend: () => ({}), hotnessEpisodes: () => [] },
  };
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  return loaded.exports.metricBarAppearance;
}

test("Hotness Assist sizes conversion bars by rate and colors high rates as healthy", () => {
  const metricBarAppearance = loadMetricBarAppearance();
  const metric = { label: "Conversion Rate", value: 98, displayValue: "98%", zScore: 3 };
  const config = { label: "Conversion Rate", displayUnit: "pct", warningThreshold: 95, criticalThreshold: 80 };
  assert.deepEqual(metricBarAppearance(metric, config), { barColor: "#10B981", barW: 98 });
  assert.deepEqual(metricBarAppearance({ ...metric, value: 105 }, config), { barColor: "#10B981", barW: 100 });
  assert.equal(metricBarAppearance({ ...metric, value: 90 }, config).barColor, "#FFF04D");
  assert.equal(metricBarAppearance({ ...metric, value: 75 }, config).barColor, "#FF073A");
});
