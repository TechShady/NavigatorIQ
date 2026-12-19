const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("non-additive metric dimensions show actual values as bars, without percentage shares", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const filename = path.join(__dirname, "DimensionModal.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => id === "./PopupWindow" ? {
    PopupWindow: React.forwardRef(({ children }, ref) => React.createElement("div", { ref }, children)),
    PopupCloseButton: props => React.createElement("button", props),
  } : id === "./AnalysisWindowControl" ? { AnalysisWindowControl: ({ onChange }) => React.createElement("button", { onClick: () => onChange(60) }, "60 days") }
    : id === "./escapeHtml" ? require("./escapeHtml.ts")
    : id === "../conversionValue" ? require("../conversionValue.ts")
      : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(loaded.exports.DimensionModal, {
      label: "CPU", onClose: () => {}, strictData: true, displayMode: "bars",
      firstTitle: "Region", secondTitle: "OS", description: "Metric values",
      formatValue: value => `${value}%`,
      fetchGeo: async () => [{ name: "East", value: 80 }, { name: "West", value: -20 }],
      fetchBrowser: async () => [{ name: "Linux", value: 30 }],
    })));
    assert.match(document.body.textContent, /Region/);
    assert.match(document.body.textContent, /East80%/);
    assert.match(document.body.textContent, /West-20%/);
    assert.match(document.body.textContent, /Linux30%/);
    assert.doesNotMatch(document.body.textContent, /SHARE/);
    assert.equal(document.querySelectorAll("svg[width='184']").length, 0);
    const percentiles = [];
    await act(async () => root.render(React.createElement(loaded.exports.DimensionModal, {
      key: "frontend", label: "Duration", onClose: () => {}, strictData: true, showPercentileSelector: true,
      fetchGeo: async pct => { percentiles.push(pct); return [{ name: "United States", value: 1 }]; },
      fetchBrowser: async () => [{ name: "Chrome", value: 1 }],
    })));
    assert.equal(document.querySelectorAll("svg[width='184']").length, 2);
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "P75").click());
    assert.deepEqual(percentiles, ["P50", "P75"]);
    await act(async () => root.render(React.createElement(loaded.exports.DimensionModal, {
      key: "conversion", label: "Conversion Rate", onClose: () => {}, strictData: true,
      fetchGeo: async () => [{ name: "US", value: 10, numerator: 2, denominator: 10, avg: 20, unit: "%", estimatedValue: 250, estimatedValueCurrency: "USD" }],
      fetchBrowser: async () => [],
    })));
    assert.match(document.body.textContent, /250\.00 USD/);
    assert.match(document.body.textContent, /assumes one order per converted session/);
    const windows = [];
    await act(async () => root.render(React.createElement(loaded.exports.DimensionModal, {
      key: "windows", label: "CPU", onClose: () => {}, strictData: true, configurableAnalysis: true,
      fetchGeo: async (_, days) => { windows.push(days); return []; },
      fetchBrowser: async () => [],
    })));
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "60 days").click());
    assert.deepEqual(windows, [30, 60]);
    await act(async () => root.render(React.createElement(loaded.exports.DimensionModal, {
      key: "failed", label: "CPU", onClose: () => {}, strictData: true,
      fetchGeo: async () => { throw new Error("Invalid dimension"); },
      fetchBrowser: async () => [],
    })));
    assert.match(document.querySelector('[role="alert"]').textContent, /Invalid dimension/);
    assert.doesNotMatch(document.body.textContent, /United States|Chrome/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
