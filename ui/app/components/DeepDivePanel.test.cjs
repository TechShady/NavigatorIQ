const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("Deep Dive renders and switches only the available spike tabs", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const filename = path.join(__dirname, "DeepDivePanel.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  const historyRequests = [];
  const execute = async () => [];
  const dependencies = {
    "./AnalysisWindowControl": { AnalysisWindowControl: () => null },
    "./SegmentQueryContext": { useDetailQuery: () => execute },
    "../deepDiveAnalysis": {},
    "../queries": { resolveDqlTimeframeEnd: () => 1000000000 },
    "./DeepDiveData": { fetchDeepDiveSeries: async (...args) => {
      historyRequests.push(args);
      if (args[0][0]?.label === "Changed") throw new Error("History unavailable");
      return { series: [], errors: [], startMs: 0 };
    } },
    "./PopupWindow": { PopupWindow: ({ children, ...props }) => React.createElement("div", props, children), PopupCloseButton: ({ children, ...props }) => React.createElement("button", props, children) },
    "./DeepDiveCharts": {},
    "../deepDiveEvidence": {},
    "../deepDiveContext": {},
    "./AllBucketPatternsReport": { AllBucketPatternsReport: () => React.createElement("div", null, "All-bucket report ready") },
    "./DimensionScanPanel": { DimensionScanPanel: () => React.createElement("div", null, "Dimension scan ready") },
    "./SaveWatchpointButton": { SaveWatchpointButton: () => null },
    "./WatchpointContext": { useWatchpoints: () => null },
    "../investigateNext": require("../investigateNext.ts"),
  };
  loaded.require = (id) => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const candidates = Array.from({ length: 4 }, (_, index) => ({ metric: { label: `Metric ${index + 1}` }, bucketIndex: index, score: 4 - index }));
  const resolved = [];
  const props = { metrics: [], candidates, from: "from", to: "to", bucketMs: 60000, riskZ: 1.5, lookback: 3, showAllBucketPatterns: true, onClose: () => {}, resolveTarget: (candidate) => { resolved.push(candidate); return new Promise(() => {}); } };
  const root = createRoot(document.getElementById("root"));
  const tabs = () => [...document.querySelectorAll("button")].filter(button => button.textContent.startsWith("Spike "));
  try {
    await act(async () => root.render(React.createElement(loaded.exports.DeepDivePanel, props)));
    assert.equal(tabs().length, 4);
    assert.equal(document.querySelector('[role="status"]').parentElement.style.fontSize, "24px");
    assert.equal(tabs()[0].style.fontSize, "inherit");
    assert.equal(document.querySelector('[aria-label="Export Deep Dive as PDF"]').style.fontSize, "24px");
    await act(async () => tabs()[3].click());
    assert.equal(resolved.at(-1), candidates[3]);
    await act(async () => root.render(React.createElement(loaded.exports.DeepDivePanel, { ...props, candidates: candidates.slice(0, 3) })));
    assert.equal(tabs().length, 3);
    assert.equal(resolved.at(-1), candidates[2]);
    await act(async () => root.render(React.createElement(loaded.exports.DeepDivePanel, { ...props, candidates: candidates.slice(0, 1) })));
    assert.equal(tabs().length, 1);
    assert.equal(resolved.at(-1), candidates[0]);
    const allButton = [...document.querySelectorAll("button")].find(button => button.textContent === "All-Bucket Patterns");
    await act(async () => allButton.click());
    assert.match(document.body.textContent, /All-bucket report ready/);
    assert.equal(historyRequests.length, 1);
    assert.equal(historyRequests[0][1], undefined);
    await act(async () => tabs()[0].click());
    await act(async () => allButton.click());
    assert.equal(historyRequests.length, 1);
    await act(async () => root.render(React.createElement(loaded.exports.DeepDivePanel, { ...props, candidates: candidates.slice(0, 1), metrics: [{ label: "Changed" }] })));
    assert.match(document.body.textContent, /All-Bucket Patterns failed: History unavailable/);
    assert.doesNotMatch(document.body.textContent, /All-bucket report ready/);
    assert.equal(document.querySelector('[aria-label="Export Deep Dive as PDF"]').disabled, true);
    await act(async () => root.render(React.createElement(loaded.exports.DeepDivePanel, { ...props, candidates: [], key: "no-spikes" })));
    assert.equal(tabs().length, 0);
    assert.match(document.body.textContent, /All-bucket report ready/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("Deep Dive charts use enlarged, responsive bars while preserving values", () => {
  const { renderToStaticMarkup } = require("react-dom/server");
  const filename = path.join(__dirname, "DeepDiveCharts.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = (id) => id === "../deepDiveAnalysis"
    ? { deepDiveTimelineBins: () => [{ start: 0, end: 1, valid: 1, elevated: 1 }] }
    : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const indicator = { label: "TTFB", count: 13, eligible: 16, baselineCount: 19, baselineEligible: 269 };
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null,
    React.createElement(loaded.exports.IndicatorChart, { title: "Leading indicators", indicators: [indicator] }),
    React.createElement(loaded.exports.SpikeTimeline, { events: [true], startMs: 0, bucketMs: 60000 }),
  ));
  const dom = new JSDOM(html);
  const bar = dom.window.document.querySelector('svg[aria-hidden="true"]');
  assert.equal(bar.style.height, "18px");
  assert.equal(bar.style.maxWidth, "500px");
  assert.equal(bar.parentElement.style.flexWrap, "wrap");
  assert.equal(bar.nextElementSibling.style.fontSize, "22px");
  assert.match(bar.nextElementSibling.textContent, /13\/16 \(81\.3%\)/);
  assert.equal(dom.window.document.querySelector('svg[role="img"]').style.height, "96px");
  dom.window.close();
});
