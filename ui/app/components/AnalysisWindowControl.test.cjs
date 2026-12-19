const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("analysis windows are anchored to the selected end and reject invalid days", async () => {
  const filename = path.join(__dirname, "AnalysisWindowControl.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => id === "../queries" ? require("../queries.ts") : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  assert.deepEqual(loaded.exports.analysisWindow('"2026-12-11T12:05:00.000Z"', 30), {
    from: '"2026-11-11T12:05:00.000Z"', to: '"2026-12-11T12:05:00.000Z"',
  });
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const root = createRoot(document.getElementById("root"));
  let chosen = 0;
  try {
    await act(async () => root.render(React.createElement(loaded.exports.AnalysisWindowControl, { days: 30, onChange: value => { chosen = value; } })));
    const input = document.querySelector("input");
    const button = document.querySelector("button");
    assert.equal(button.disabled, true);
    const change = async value => act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(input, value);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await change("366");
    assert.equal(button.disabled, true);
    await change("60");
    assert.equal(button.disabled, false);
    await act(async () => button.click());
    assert.equal(chosen, 60);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
