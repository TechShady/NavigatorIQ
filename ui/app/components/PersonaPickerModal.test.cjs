const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("launch picker waits for settings and skips selection only when one persona remains", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const filename = path.join(__dirname, "PersonaPickerModal.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => id === "@dynatrace-sdk/react-hooks" ? {
    useUserAppState: () => ({ isLoading: false, data: { value: "removed" } }),
    useSetUserAppState: () => ({ execute: () => {} }),
  } : id === "./PopupWindow" ? {
    PopupWindow: ({ children }) => React.createElement("div", null, children),
    PopupToggle: () => null,
  } : id === "./PersonaHealthIndicator" ? { PersonaHealthIndicator: () => null } : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const one = { id: "remaining", label: "Remaining", icon: "x", description: "", tabSummary: "" };
  const another = { ...one, id: "another", label: "Another" };
  const root = createRoot(document.getElementById("root"));
  const render = (personas, settingsReady) => React.createElement(loaded.exports.PersonaPickerModal, {
    personas, settingsReady, appVersion: "1", whatsNew: [], onApply: () => {},
  });
  try {
    await act(async () => root.render(render([one, another], false)));
    assert.doesNotMatch(document.body.textContent, /Select Your Role/);
    await act(async () => root.render(render([one], true)));
    assert.doesNotMatch(document.body.textContent, /Select Your Role/);
    await act(async () => root.render(render([one, another], true)));
    assert.doesNotMatch(document.body.textContent, /Select Your Role/);
    await act(async () => root.unmount());
    const second = createRoot(document.getElementById("root"));
    await act(async () => second.render(render([one, another], true)));
    assert.match(document.body.textContent, /Select Your Role/);
    await act(async () => second.unmount());
  } finally {
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
