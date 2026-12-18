const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

function loadPopupWindow() {
  const filename = path.join(__dirname, "PopupWindow.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => id === "./PopupWindow.css" ? {}
    : id === "@dynatrace/strato-icons"
      ? { MaximizeIcon: () => null, MinimizeIcon: () => null }
      : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  return loaded.exports;
}

test("popup windows can be dragged by a marked header, but not by its controls", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const { PopupWindow } = loadPopupWindow();
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(PopupWindow, {
      id: "popup",
      style: { position: "fixed", left: 100, top: 100, width: 300, height: 200 },
    },
    React.createElement("div", { "data-popup-drag-handle": "", id: "header" },
      React.createElement("span", null, "Title"),
      React.createElement("button", { id: "close" }, "Close")),
    React.createElement("div", null, "Content"))));
    const popup = document.getElementById("popup");
    popup.getBoundingClientRect = () => ({ left: 100, top: 100, width: 300, height: 200, right: 400, bottom: 300, x: 100, y: 100, toJSON: () => ({}) });

    await act(async () => document.getElementById("header").dispatchEvent(new window.MouseEvent("mousedown", {
      bubbles: true, button: 0, clientX: 120, clientY: 120,
    })));
    await act(async () => window.dispatchEvent(new window.MouseEvent("mousemove", {
      bubbles: true, clientX: 170, clientY: 150,
    })));
    assert.equal(popup.style.left, "150px");
    assert.equal(popup.style.top, "130px");
    await act(async () => window.dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true })));

    await act(async () => document.getElementById("close").dispatchEvent(new window.MouseEvent("mousedown", {
      bubbles: true, button: 0, clientX: 150, clientY: 130,
    })));
    await act(async () => window.dispatchEvent(new window.MouseEvent("mousemove", {
      bubbles: true, clientX: 250, clientY: 230,
    })));
    assert.equal(popup.style.left, "150px");
    assert.equal(popup.style.top, "130px");
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("popup windows infer a title heading as a drag handle", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const { PopupWindow } = loadPopupWindow();
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(PopupWindow, {
      id: "popup",
      style: { position: "fixed", left: 40, top: 60, width: 300, height: 200 },
    }, React.createElement("div", null, React.createElement("h2", { id: "title" }, "Title")), React.createElement("div", null, "Content"))));
    const popup = document.getElementById("popup");
    popup.getBoundingClientRect = () => ({ left: 40, top: 60, width: 300, height: 200, right: 340, bottom: 260, x: 40, y: 60, toJSON: () => ({}) });
    await act(async () => document.getElementById("title").dispatchEvent(new window.MouseEvent("mousedown", {
      bubbles: true, button: 0, clientX: 50, clientY: 70,
    })));
    await act(async () => window.dispatchEvent(new window.MouseEvent("mousemove", {
      bubbles: true, clientX: 70, clientY: 90,
    })));
    assert.equal(popup.style.left, "60px");
    assert.equal(popup.style.top, "80px");
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
