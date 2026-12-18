const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("Knowledgebase App opens the current tenant's skills page beside download", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const filename = path.join(__dirname, "FtrSkillPanel.tsx");
  const dependencies = {
    "@dynatrace-sdk/app-environment": { getEnvironmentUrl: () => "https://other.apps.dynatrace.com" },
    "./PopupWindow": {
      PopupWindow: ({ children, ...props }) => React.createElement("div", props, children),
      PopupCloseButton: props => React.createElement("button", props),
    },
    "../ftrSkill": require("../ftrSkill.ts"),
  };
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const root = require("react-dom/client").createRoot(document.getElementById("root"));
  try {
    const context = { persona: "Services", metric: "Errors", row: "example", from: "now()-2h", to: "now()" };
    await act(async () => root.render(React.createElement(loaded.exports.FtrSkillPanel, { context, onClose: () => {} })));
    const link = [...document.querySelectorAll("a")].find(element => element.textContent === "Knowledgebase App");
    assert.equal(link.href, "https://other.apps.dynatrace.com/ui/apps/dynatrace.agent.studio/skills");
    assert.equal(link.previousElementSibling.textContent, "Download SKILL.md");
    assert.equal(link.target, "_blank");
    assert.equal(link.rel, "noopener noreferrer");
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
