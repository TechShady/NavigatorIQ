const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

function loadEasterEgg() {
  const filename = path.join(__dirname, "EasterEgg.tsx");
  const dependencies = {
    "./PopupWindow": {
      PopupWindow: ({ children, ...props }) => React.createElement("div", props, children),
      PopupCloseButton: props => React.createElement("button", props),
    },
  };
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  return loaded.exports.EasterEgg;
}

test("Ctrl+Shift+E opens the image popup and Escape closes it", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const root = createRoot(document.getElementById("root"));
  try {
    const EasterEgg = loadEasterEgg();
    await act(async () => root.render(React.createElement(EasterEgg)));

    const wrongShortcut = new dom.window.KeyboardEvent("keydown", { key: "e", ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => window.dispatchEvent(wrongShortcut));
    assert.equal(document.querySelector("img"), null);

    const shortcut = new dom.window.KeyboardEvent("keydown", { key: "E", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
    await act(async () => window.dispatchEvent(shortcut));
    assert.equal(shortcut.defaultPrevented, true);
    assert.equal(document.querySelector('[role="dialog"]')?.getAttribute("aria-label"), "Easter egg");
    assert.equal(document.querySelector("img")?.getAttribute("src"), "assets/Eddie.png");

    await act(async () => window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    assert.equal(document.querySelector("img"), null);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
