const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("conversion dimensions include observed-value estimates when per-metric AOV is configured", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const rows = [
    { country: "US", os: "iOS", numerator: "8", denominator: "10" },
    { country: "CA", os: "iOS", numerator: "2", denominator: "5" },
  ];
  let dimensionProps;
  const dependencies = {
    "./ForecastModal": { ForecastModal: () => null },
    "./KpiHeatmapPanel": { KpiHeatmapPanel: () => null },
    "./DimensionModal": { DimensionModal: props => { dimensionProps = props; return null; } },
    "./DqlDrillData": { getDqlDimensions: async () => rows, getDqlHistory: async () => ({ values: [], startMs: 0, endMs: 0 }) },
    "./SegmentQueryContext": { useDetailQuery: () => async () => [] },
    "../queries": require("../queries.ts"),
    "../conversionValue": require("../conversionValue.ts"),
  };
  const filename = path.join(__dirname, "DqlSharedPanel.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const { createRoot } = require("react-dom/client");
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(loaded.exports.DqlSharedPanel, {
      type: "dimension",
      label: "US",
      context: { metric: { label: "Conversion Rate", averageOrderValue: 25, averageOrderValueCurrency: "USD" }, row: "US", mobileSession: false, from: "now()-2h", to: "now()" },
      onClose: () => {},
    })));
    assert.equal(dimensionProps.firstTitle, "Country");
    assert.equal(dimensionProps.strictData, true);
    assert.deepEqual(await dimensionProps.fetchGeo(), [
      { name: "US", value: 10, numerator: 8, denominator: 10, avg: 80, unit: "%", estimatedValue: 200, estimatedValueCurrency: "USD" },
      { name: "CA", value: 5, numerator: 2, denominator: 5, avg: 40, unit: "%", estimatedValue: 50, estimatedValueCurrency: "USD" },
    ]);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
