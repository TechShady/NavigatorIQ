const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

const filename = path.join(__dirname, "DynatraceIntelligence.tsx");
let requests = 0;
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.require = id => {
  if (id === "./PopupWindow") return {
    PopupWindow: ({ children }) => React.createElement("div", null, children),
    PopupCloseButton: props => React.createElement("button", props),
  };
  if (id === "@dynatrace-sdk/client-davis-copilot") return {
    publicClient: { recommenderConversation: () => { requests++; return new Promise(() => {}); } },
  };
  if (id === "./AIAssist") return {
    AIAssistPanel: () => null,
    MarkdownContent: () => null,
    ensureStyles: () => {},
  };
  return require(id);
};
loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
}).outputText, filename);

test("Dynatrace Intelligence formats structured responses into animated Markdown sections", () => {
  const formatted = loaded.exports.formatDynatraceIntelligenceResponse(JSON.stringify({
    summary: "The service has an elevated failure rate.",
    insights: [{ severity: "warning", icon: "⚠️", text: "Failures cluster during peak traffic." }],
    recommendations: [{ impact: "high", text: "Check the latest deployment." }],
  }));
  assert.match(formatted, /## Short answer/);
  assert.match(formatted, /## Evidence/);
  assert.match(formatted, /## Triage/);
  assert.match(loaded.exports.formatDynatraceIntelligenceResponse("## Likely cause\nA hypothesis."), /## Likely cause/);
});

test("Dynatrace Intelligence loading copy uses the retired-name-free label", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  function Harness() {
    const { panel } = loaded.exports.useDTIntelligence(0, () => ({ text: "Analyze this.", contextData: "" }));
    return React.createElement(React.Fragment, null, panel, React.createElement(loaded.exports.DynatraceIntelligenceSection, {
      prompt: "Investigate the selected service.",
      contextData: "Persona: SRE",
    }));
  }
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(loaded.exports.DTIntelligenceContext.Provider, {
      value: { open: true, close: () => {}, activeTab: 0, enabled: true },
    }, React.createElement(Harness))));
    assert.match(document.body.textContent, /Analyzing\.\.\./);
    assert.equal((document.body.textContent.match(/Analyzing\.\.\./g) ?? []).length, 2);
    assert.doesNotMatch(document.body.textContent, /Davis CoPilot/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("Diagnose Intelligence does not render or request analysis when disabled", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const root = createRoot(document.getElementById("root"));
  const render = enabled => root.render(React.createElement(loaded.exports.DTIntelligenceContext.Provider, {
    value: { open: false, close: () => {}, activeTab: 0, enabled },
  }, React.createElement(loaded.exports.DynatraceIntelligenceSection, { prompt: "Analyze", contextData: "context" })));
  try {
    const before = requests;
    await act(async () => render(false));
    assert.equal(document.querySelector('[aria-label="Dynatrace Intelligence analysis"]'), null);
    assert.equal(requests, before);
    await act(async () => render(true));
    assert.ok(document.querySelector('[aria-label="Dynatrace Intelligence analysis"]'));
    assert.equal(requests, before + 1);
    await act(async () => render(false));
    assert.equal(document.querySelector('[aria-label="Dynatrace Intelligence analysis"]'), null);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("DQL Diagnose supplies the selected persona and measured history to Dynatrace Intelligence", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  let intelligence;
  const panelFile = path.join(__dirname, "MobileSessionDrillPanel.tsx");
  const panelModule = new Module(panelFile, module);
  panelModule.filename = panelFile;
  panelModule.require = id => {
    if (id === "./DynatraceIntelligence") return { DynatraceIntelligenceSection: props => {
      intelligence = props;
      return React.createElement("section", { "aria-label": "Dynatrace Intelligence analysis" }, "Dynatrace Intelligence: measured history guidance");
    }, INTELLIGENCE_PRINT_STYLES: "print intelligence styles" };
    if (id === "./DqlDrillData") return {
      getDqlHistory: async () => ({ values: [2, 4, 8], startMs: 0, endMs: 10800000, bucketMs: 3600000 }),
      usesMobileSessionRows: () => true,
    };
    if (id === "./PopupWindow") return {
      PopupWindow: ({ children, ...props }) => React.createElement("div", props, children),
      PopupCloseButton: props => React.createElement("button", props),
    };
    if (id === "@dynatrace-sdk/react-hooks") return {};
    if (id === "./ForecastModal") return {};
    if (id.startsWith("../")) return require(`${id}.ts`);
    return require(id);
  };
  panelModule._compile(ts.transpileModule(fs.readFileSync(panelFile, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, panelFile);
  const root = createRoot(document.getElementById("root"));
  const context = { metric: { label: "Errors" }, row: "Mobile app", mobileSession: false, from: "now()-2h", to: "now()" };
  try {
    await act(async () => root.render(React.createElement(panelModule.exports.MobileSessionDrillPanel, {
      type: "diagnose", frontend: "Mobile app", personaLabel: "Mobile Experience", from: context.from, to: context.to, context, onClose: () => {},
    })));
    assert.match(document.body.textContent, /Dynatrace Intelligence/);
    assert.match(intelligence.prompt, /Mobile Experience/);
    assert.match(intelligence.contextData, /Selected row: Mobile app/);
    assert.match(intelligence.contextData, /Latest complete hour: 8/);
    assert.match(intelligence.contextData, /Segment, trace, deployment, problem and causal evidence are not included/);
    const printDocument = document.implementation.createHTMLDocument();
    window.open = () => ({ document: printDocument, print: () => {} });
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "📄 PDF").click());
    assert.match(printDocument.body.textContent, /Dynatrace Intelligence: measured history guidance/);
    assert.match(printDocument.body.textContent, /Baseline distribution/);
    assert.match(printDocument.head.textContent, /print intelligence styles/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
