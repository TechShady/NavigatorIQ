const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("simulation panel shows scoped evidence, model, graph, thresholds and query errors", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const traffic = Array.from({ length: 48 }, (_, i) => i % 20 + 10);
  const history = { traffic, values: traffic.map(x => x * 0.1), trafficLabel: "Service requests per hour", startMs: 0, endMs: 3600000, unit: "%" };
  const historyRequests = [];
  const executeDetailQuery = async () => [];
  let finishLoading;
  const filename = path.join(__dirname, "SimulationPanel.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => id === "./SimulationData" ? {
    automaticTraffic: () => history.trafficLabel,
    fetchSimulationHistory: async (context, days, template) => {
      historyRequests.push({ context, days });
      if (template) throw new Error("Access denied");
      if (context.target.label === "Loading") return new Promise(resolve => { finishLoading = () => resolve(history); });
      return history;
    },
  } : id === "./PopupWindow" ? {
    PopupWindow: ({ children, ...props }) => React.createElement("div", props, children),
    PopupCloseButton: props => React.createElement("button", props),
  } : id === "./SegmentQueryContext" ? { useDetailQuery: () => executeDetailQuery }
    : id === "../simulationAnalysis" ? require("../simulationAnalysis.ts") : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(loaded.exports.SimulationPanel, {
      context: { metric: { label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg", displayUnit: "pct", warningThreshold: 4, criticalThreshold: 8 }, target: { label: "Host" } },
      onClose: () => {},
    })));
    assert.match(document.body.textContent, /Service requests per hour/);
    assert.match(document.body.textContent, /PCC · paired coverage/);
    assert.match(document.body.textContent, /Threshold status/);
    assert.ok(document.querySelector('[aria-label="Historical paired hourly traffic and metric values with scenario estimate"]'));
    assert.equal(historyRequests[0].days, 30);
    assert.match(document.body.textContent, /independent of the dashboard timeframe/);
    assert.match(document.body.textContent, /Blue dots: one observed hour each/);
    assert.match(document.body.textContent, /Yellow dot: simulated scenario/);
    assert.match(document.body.textContent, /This is not a timeline/);
    assert.match(document.body.textContent, /Observed average: X/);
    assert.match(document.body.textContent, /Scenario: X/);
    const trafficTicks = [...document.querySelectorAll('g[aria-label="Traffic axis"] text')].map(node => node.textContent);
    const metricTicks = [...document.querySelectorAll('g[aria-label="Metric axis"] text')].map(node => node.textContent);
    assert.equal(trafficTicks.length, 5);
    assert.equal(metricTicks.length, 5);
    assert.equal(trafficTicks[0], "0");
    assert.equal(trafficTicks.at(-1), "29");
    assert.equal(metricTicks.at(-1), "2.9");
    const firstPoint = document.querySelector("svg circle");
    const original = [firstPoint.getAttribute("cx"), firstPoint.getAttribute("cy")];
    const amount = document.getElementById("simulation-amount");
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(amount, "500");
      amount.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    assert.notDeepEqual([document.querySelector("svg circle").getAttribute("cx"), document.querySelector("svg circle").getAttribute("cy")], original);
    const expandedTicks = [...document.querySelectorAll('g[aria-label="Traffic axis"] text')].map(node => node.textContent);
    const expandedMetricTicks = [...document.querySelectorAll('g[aria-label="Metric axis"] text')].map(node => node.textContent);
    assert.ok(Number(expandedTicks.at(-1)) > Number(trafficTicks.at(-1)));
    assert.ok(Number(expandedMetricTicks.at(-1)) > Number(metricTicks.at(-1)));
    assert.equal(document.querySelector("svg circle:last-of-type").getAttribute("cx"), "535");
    assert.equal(document.querySelector("svg circle:last-of-type").getAttribute("cy"), "40");
    assert.equal(document.getElementById("simulation-change").value, "300");
    assert.match(document.body.textContent, /this scenario is allowed/);
    assert.match(document.body.textContent, /axes expand as needed/);
    await act(async () => {
      const select = document.getElementById("simulation-history-days");
      select.value = "90";
      select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });
    assert.equal(historyRequests.at(-1).days, 90);
    const printDocument = document.implementation.createHTMLDocument();
    let printed = false;
    window.open = () => ({ document: printDocument, print: () => { printed = true; } });
    await act(async () => document.querySelector('[aria-label="Export Simulate as PDF"]').click());
    assert.match(printDocument.body.textContent, /CPU · Host/);
    assert.match(printDocument.body.textContent, /Traffic change: 500% · Simulation history: last 90 days/);
    assert.match(printDocument.body.textContent, /Traffic signal: Service requests per hour/);
    assert.match(printDocument.body.textContent, /Scenario metric/);
    assert.match(printDocument.body.textContent, /prediction range/);
    assert.match(printDocument.body.textContent, /Extrapolation/);
    assert.match(printDocument.body.textContent, /History:/);
    assert.ok(printDocument.querySelector("svg"));
    assert.equal(printDocument.querySelectorAll("input, select, textarea, button").length, 0);
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(printed, true);
    let alertMessage;
    window.open = () => null;
    window.alert = message => { alertMessage = message; };
    await act(async () => document.querySelector('[aria-label="Export Simulate as PDF"]').click());
    assert.match(alertMessage, /allow pop-ups/);
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "Use custom query").click());
    const textarea = document.querySelector('[aria-label="Custom traffic history DQL"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value").set.call(textarea, "fetch logs");
      textarea.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "Run traffic query").click());
    assert.match(document.querySelector('[role="alert"]').textContent, /Access denied/);
    history.traffic = Array.from({ length: 48 }, (_, i) => 26 + i % 4);
    history.values = history.traffic.map((_, i) => [170, 190, 190, 170][i % 4]);
    await act(async () => root.render(React.createElement(loaded.exports.SimulationPanel, {
      key: "weak", context: { metric: { label: "Avg Query Time", metricKey: "", aggregation: "avg" }, target: { label: "Database" } },
      onClose: () => {},
    })));
    const scenarioCard = [...document.querySelectorAll("strong")].find(element => element.textContent === "Unavailable").parentElement;
    assert.match(scenarioCard.textContent, /Scenario metricUnavailableWhy:.*weak linear relationship.*PCC 0\.00/);
    assert.match(document.body.textContent, /no validated prediction is shown/);
    assert.match(document.body.textContent, /No scenario dot or line is shown/);
    assert.doesNotMatch(document.body.textContent, /Yellow dot: simulated scenario/);
    const unavailableReport = document.implementation.createHTMLDocument();
    window.open = () => ({ document: unavailableReport, print: () => {} });
    await act(async () => document.querySelector('[aria-label="Export Simulate as PDF"]').click());
    assert.match(unavailableReport.body.textContent, /Scenario metricUnavailableWhy:.*weak linear relationship/);
    assert.ok(unavailableReport.querySelector("svg"));
    history.traffic = Array(48).fill(null);
    await act(async () => root.render(React.createElement(loaded.exports.SimulationPanel, {
      key: "missing", context: { metric: { label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg", displayUnit: "pct" }, target: { label: "Host" } },
      onClose: () => {},
    })));
    assert.match(document.body.textContent, /metric 48\/48 · traffic 0\/48 · matched 0\/48/);
    assert.match(document.body.textContent, /Observed averageUnavailable/);
    await act(async () => root.render(React.createElement(loaded.exports.SimulationPanel, {
      key: "loading", context: { metric: { label: "LCP", metricKey: "dt.frontend.web.page.largest_contentful_paint", aggregation: "avg" }, target: { label: "Loading", dimensionSource: "dt.smartscape.frontend" } },
      onClose: () => {},
    })));
    const loading = document.querySelector('[role="status"]');
    assert.equal(document.querySelector('[aria-label="Export Simulate as PDF"]').disabled, true);
    assert.match(loading.textContent, /Loading aligned hourly history/);
    assert.match(loading.textContent, /bounded chunks/);
    assert.ok(loading.querySelector(".iq-simulation-spinner"));
    await act(async () => finishLoading());
    assert.equal(document.querySelector(".iq-simulation-spinner"), null);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
