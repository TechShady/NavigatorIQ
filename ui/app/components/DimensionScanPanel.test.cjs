const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("dimension scan is opt-in and stale work is cancelled when settings change", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const filename = path.join(__dirname, "DimensionScanPanel.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  const calls = [];
  loaded.require = id => id === "./DimensionScanData" ? {
    scanDimensions: (...args) => new Promise(resolve => calls.push({ args, resolve })),
  } : id === "../deepDiveAnalysis" ? {} : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const props = { metrics: [], endMs: 86400000, bucketMs: 3600000, analysisDays: 1, riskZ: 1.5, lookback: 3 };
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(loaded.exports.DimensionScanPanel, props)));
    assert.equal(calls.length, 0);
    await act(async () => document.querySelector("button").click());
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args[6](), true);
    await act(async () => root.render(React.createElement(loaded.exports.DimensionScanPanel, { ...props, endMs: props.endMs + props.bucketMs })));
    assert.equal(calls[0].args[6](), false);
    assert.equal(calls.length, 1);
    await act(async () => calls[0].resolve({ groups: [], excluded: [], startMs: 0, endMs: props.endMs }));
    assert.doesNotMatch(document.body.textContent, /No compatible Follow the Red dimensions/);
    await act(async () => document.querySelector("button").click());
    assert.equal(calls.length, 2);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
