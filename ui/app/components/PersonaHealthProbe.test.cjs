const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

function load(filename, dependencies) {
  const modulePath = path.join(__dirname, filename);
  const loaded = new Module(modulePath, module);
  loaded.filename = modulePath;
  loaded.require = (id) => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(modulePath, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, modulePath);
  return loaded.exports;
}

test("persona health waits for its own metrics, matches its assessment, and surfaces query failures", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const queries = load("..\\queries.ts", {});
  const intelligence = load("..\\intelligence.ts", { "./constants": { DEFAULT_THRESHOLDS: {} } });
  let standard = { isSuccess: true, isError: false, data: { records: [{ m0: [5, 5, 5] }] }, error: null };
  let custom = { isSuccess: false, isError: false, data: undefined, error: null };
  const { PersonaHealthProbe } = load("PersonaHealthProbe.tsx", {
    "@dynatrace-sdk/react-hooks": { useDql: ({ query }) => query.startsWith("timeseries") ? standard : custom },
    "../queries": queries,
    "../intelligence": intelligence,
  });
  const metrics = [
    { label: "Latency", metricKey: "test.latency", aggregation: "avg", warningThreshold: 4, criticalThreshold: 10 },
    { label: "Errors", type: "dql", dqlQuery: "fetch logs", warningThreshold: 3, criticalThreshold: 7 },
  ];
  const statuses = [];
  const props = { id: "developer", behavior: "developer", generation: "one", metrics, unavailable: [], fallbackAvailable: true, thresholds: {}, current: {}, previous: {}, timeframe: { label: "test" }, from: "now()-2h", to: "now()", interval: "5m", seed: 0, report: (_id, _generation, status) => statuses.push(status) };
  const root = createRoot(document.getElementById("root"));
  const render = async () => act(async () => root.render(React.createElement(PersonaHealthProbe, props)));
  try {
    await render();
    assert.equal(statuses.at(-1).state, "loading");
    custom = { isSuccess: true, isError: false, data: { records: [{ value: [8, 8, 8] }] }, error: null };
    await render();
    const parsed = [...queries.parseCustomHeat(standard.data.records, metrics), queries.parseDqlHeatResult(custom.data.records, metrics[1])];
    const assessment = intelligence.computeAssessment({}, {}, "developer", {}, props.timeframe, parsed, metrics);
    assert.equal(assessment.overallHealth, "red");
    assert.deepEqual(statuses.at(-1), { state: "ready", health: assessment.overallHealth });
    custom = { isSuccess: false, isError: true, data: undefined, error: new Error("Permission denied") };
    await render();
    assert.deepEqual(statuses.at(-1), { state: "error", message: "Errors query failed: Permission denied" });
    standard = { isSuccess: true, isError: false, data: { records: [] }, error: null };
    custom = { isSuccess: true, isError: false, data: { records: [{ value: [8, 8, 8] }] }, error: null };
    await render();
    const partial = intelligence.computeAssessment({}, {}, "developer", {}, props.timeframe, [queries.parseDqlHeatResult(custom.data.records, metrics[1])], metrics);
    assert.deepEqual(statuses.at(-1), { state: "ready", health: partial.overallHealth });
    custom = { isSuccess: true, isError: false, data: { records: [{ value: "invalid" }] }, error: null };
    await render();
    assert.equal(statuses.at(-1).state, "error");
    const digital = {
      ...props, id: "digital", behavior: "digital",
      metrics: [{ label: "LCP", metricKey: "test.lcp", aggregation: "avg", warningThreshold: 4, criticalThreshold: 10 }],
      current: { digitalTimelapse: { errorRateTimeline: [0, 0, 0], durationTimeline: [0, 0, 0], lcpTimeline: [2, 2, 2], ttfbTimeline: [0, 0, 0], eventsTimeline: [1, 1, 1] } },
    };
    await act(async () => root.render(React.createElement(PersonaHealthProbe, { ...digital, key: "digital" })));
    const fallback = intelligence.computeAssessment(digital.current, {}, "digital", {}, digital.timeframe, undefined, digital.metrics);
    assert.equal(fallback.overallHealth, "green");
    assert.deepEqual(statuses.at(-1), { state: "ready", health: fallback.overallHealth });
    await act(async () => root.render(React.createElement(PersonaHealthProbe, { ...digital, key: "scoped", fallbackAvailable: false })));
    assert.deepEqual(statuses.at(-1), { state: "error", message: "Application-scoped assessment data is unavailable." });
    await act(async () => root.render(React.createElement(PersonaHealthProbe, { ...digital, key: "unsupported", unavailable: ["Business rate"] })));
    assert.match(statuses.at(-1).message, /Business rate/);
    const mobileMetric = require("../constants.ts").DEFAULT_HEAT_METRICS.mobile.find(metric => metric.label === "Errors per Active Session-Minute");
    standard = { isSuccess: true, isError: false, data: { records: [] }, error: null };
    await act(async () => root.render(React.createElement(PersonaHealthProbe, {
      ...props, key: "mobile", id: "mobile", behavior: "mobile", metrics: [mobileMetric],
    })));
    assert.deepEqual(statuses.at(-1), { state: "error", message: "Errors per Active Session-Minute returned no usable timeline for this timeframe." });
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("persona picker distinguishes loading from unavailable and explains the selected error", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const indicator = load("PersonaHealthIndicator.tsx", {});
  const { PersonaPickerModal } = load("PersonaPickerModal.tsx", {
    "./PersonaHealthIndicator": indicator,
    "./PopupWindow": { PopupWindow: ({ children }) => React.createElement("div", null, children), PopupToggle: () => null },
    "@dynatrace-sdk/react-hooks": { useUserAppState: () => ({ isLoading: false, data: {} }), useSetUserAppState: () => ({ execute: () => {} }) },
  });
  const personas = [
    { id: "developer", icon: "D", label: "Developer", description: "", tabSummary: "" },
    { id: "digital", icon: "X", label: "Digital Experience", description: "", tabSummary: "" },
  ];
  const root = createRoot(document.getElementById("root"));
  const report = { developer: { state: "loading" }, digital: { state: "error", message: "Metrics query failed: denied" } };
  let applied;
  try {
    await act(async () => root.render(React.createElement(PersonaPickerModal, { appVersion: "1", whatsNew: [], personas, onApply: () => {}, personaHealth: report })));
    assert.match(document.body.textContent, /Checking persona health \(1 remaining\)/);
    assert.equal(document.querySelectorAll(".iq-persona-spinner").length, 2);
    const digital = [...document.querySelectorAll("button")].find((button) => button.textContent.includes("Digital Experience"));
    await act(async () => digital.click());
    assert.match(document.querySelector("[role=alert]").textContent, /Metrics query failed: denied/);
    report.developer = { state: "ready", health: "green" };
    await act(async () => root.render(React.createElement(PersonaPickerModal, { appVersion: "1", whatsNew: [], personas, onApply: () => {}, personaHealth: report })));
    assert.doesNotMatch(document.body.textContent, /Checking persona health/);
    assert.equal(document.querySelectorAll(".iq-persona-spinner").length, 0);
    assert.ok(document.querySelector('[aria-label="Health: green"]'));
    await act(async () => root.render(React.createElement(PersonaPickerModal, {
      appVersion: "1", whatsNew: [], personas: [personas[0]], defaultPersonaId: "developer", onApply: id => { applied = id; }, personaHealth: report,
    })));
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent.includes("Continue as Developer")).click());
    assert.equal(applied, "developer");
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
