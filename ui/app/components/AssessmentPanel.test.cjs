const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("assessment rows open the matching heat bucket and disable unavailable intervals", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  let deepDiveProps;
  const dependencies = {
    "./PopupWindow": {
      PopupWindow: ({ children }) => React.createElement("div", null, children),
      PopupCloseButton: props => React.createElement("button", props),
    },
    "@dynatrace-sdk/app-environment": { getEnvironmentUrl: () => "https://example.invalid" },
    "./HotnessAssist": { HotnessAssistButton: () => null },
    "./HotnessForecastPanel": {},
    "./HotnessCalendarPanel": {},
    "./ExploreModal": {},
    "../queries": require("../queries.ts"),
    "../deepDiveAnalysis": { selectDeepDiveCandidates: () => [] },
    "../problemAssessment": require("../problemAssessment.ts"),
    "../investigateNext": require("../investigateNext.ts"),
    "./WatchpointContext": { useWatchpoints: () => null },
    "./DeepDivePanel": { DeepDivePanel: props => { deepDiveProps = props; return React.createElement("div", null, "Selected Deep Dive"); } },
  };
  const filename = path.join(__dirname, "AssessmentPanel.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const root = createRoot(document.getElementById("root"));
  const scores = [1, 2, 3, 0];
  const assessment = {
    dataAvailable: true, redItems: [], yellowItems: [], greenItems: [], overallHealth: "green",
    healthScore: 90, narrative: "", heatScores: scores, bucketLabel: "5-min",
    bucketDetails: scores.map((zScore, bucketIndex) => ({ bucketIndex, zScore, level: "normal", metrics: [] })),
  };
  const props = { assessment, isLoading: false, deploymentBuckets: [false, true, false, false, true], davisProblemCounts: [0, 0, 2, 0, 1] };
  const button = text => [...document.querySelectorAll("button")].find(item => item.textContent.includes(text));
  try {
    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, props)));
    await act(async () => button("Deployment Assessment").click());
    await act(async () => button("Problem Assessment").click());
    const deployment = button("Deployment #1 · Bucket 2");
    const problem = button("Bucket 3 · 2 problems opened");
    assert.match(deployment.textContent, /Before Z=1\.00.*Bucket Z=2\.00.*After Z=3\.00.*Change \+2\.00 Z.*Higher heat.*Open bucket/);
    assert.match(problem.textContent, /Before Z=2\.00.*Bucket Z=3\.00.*After Z=0\.00.*Change -2\.00 Z.*Lower heat/);
    assert.notEqual(deployment.style.background, problem.style.background);
    assert.equal(button("Deployment #2 · Bucket 5").disabled, true);
    assert.equal(button("Bucket 5 · 1 problem opened").disabled, true);

    await act(async () => deployment.click());
    assert.match(document.body.textContent, /Bucket 2 · Why is this hot\?/);
    const graphBar = document.querySelector('[title^="Bucket 1: Z="]');
    await act(async () => graphBar.parentElement.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true })));
    await act(async () => window.dispatchEvent(new dom.window.MouseEvent("mouseup", { bubbles: true })));
    assert.match(document.body.textContent, /Bucket 1 · Why is this hot\?/);
    await act(async () => problem.click());
    assert.match(document.body.textContent, /Bucket 3 · Why is this hot\?/);
    assert.doesNotMatch(document.body.textContent, /Bucket 2 · Why is this hot\?/);

    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, davisProblemCounts: [0, 0, 2] })));
    assert.equal(button("Bucket 3 · 2 problems opened").disabled, true);
    assert.match(button("Bucket 3 · 2 problems opened").textContent, /Comparison unavailable.*Bucket unavailable/);

    const latency = { label: "Latency", metricKey: "dt.service.request.response_time", aggregation: "avg" };
    const rankedAssessment = {
      ...assessment,
      redItems: [{ severity: "red", title: "Latency critical", metricLabel: "Latency", detail: "Latency is high", recommendation: "Review requests" }],
      bucketDetails: scores.map((zScore, bucketIndex) => ({ bucketIndex, zScore, level: "normal", metrics: [{ label: "Latency", value: zScore, displayValue: String(zScore), zScore }] })),
    };
    await act(async () => root.render(React.createElement(loaded.exports.AssessmentPanel, { ...props, assessment: rankedAssessment, heatMetrics: [latency] })));
    assert.match(document.body.textContent, /Investigate next.*Latency critical.*2\/4 displayed buckets.*Review requests/s);
    const timeframe = document.getElementById(button("Timeframe Assessment").getAttribute("aria-controls"));
    assert.ok(timeframe.contains(button("Open bucket 3")));
    assert.equal(timeframe.hidden, true);
    await act(async () => button("Timeframe Assessment").click());
    assert.equal(timeframe.hidden, false);
    await act(async () => button("Open bucket 3").click());
    assert.match(document.body.textContent, /Bucket 3 · Why is this hot/);
    await act(async () => button("Open Deep Dive").click());
    assert.equal(deepDiveProps.candidates[0].metric, latency);
    assert.equal(deepDiveProps.candidates[0].bucketIndex, 2);
    await act(async () => button("Timeframe Assessment").click());
    assert.equal(timeframe.hidden, true);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
