const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("Follow the Red renders independent sections and scopes row actions to the selected dimension", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const queries = [];
  let deepDiveTarget;
  let dimensionProps;
  const dependencies = {
    "./PopupWindow": {
      PopupWindow: ({ children }) => React.createElement("div", null, children),
      PopupCloseButton: props => React.createElement("button", props),
      PopupStatusWindow: ({ children }) => React.createElement("div", null, children),
    },
    "@dynatrace-sdk/app-environment": { getEnvironmentUrl: () => "https://example.invalid" },
    "@dynatrace-sdk/react-hooks": {},
    "../queries": require("../queries.ts"),
    "../constants": require("../constants.ts"),
    "./DqlDrillData": { executeDetailQuery: async (query, complete) => {
      queries.push(query);
      if (query.includes("makeTimeseries")) {
        assert.equal(complete, true);
        const from = JSON.parse(query.match(/from:("[^"]+")/)[1]);
        const to = JSON.parse(query.match(/to:("[^"]+")/)[1]);
        const count = (Date.parse(to) - Date.parse(from)) / 900000;
        assert.ok(count <= 1400);
        return [{ timeframe: { start: from, end: to }, value: Array(count).fill(2) }];
      }
      if (query.includes("by:{displayName=toString(frontend.name)}")) return [{ entityId: "APP-1", dimensionValue: "App", displayName: "App", avg: 10, sessions: 3 }];
      if (query.includes("by:{displayName=toString(arrayElement")) return [{ entityId: "", dimensionValue: "/home", displayName: "/home", avg: 20, sessions: 5 }];
      if (query.includes("| summarize count = count()")) return [{ name: "Group", count: "5", avgVal: 10 }];
      if (query.startsWith("timeseries") && query.includes("| fields entityId=")) return [{ entityId: "HOST-1", dimensionValue: "HOST-1", displayName: "Server", avg: 70 }];
      if (query.startsWith("timeseries") && query.includes("| fields name=")) {
        assert.equal(complete, true);
        return [{ name: "Group", value: 70 }];
      }
      throw new Error("Unexpected query");
    } },
    "./ForecastModal": { ForecastModal: ({ label }) => React.createElement("div", { role: "status" }, label) },
    "./KpiHeatmapPanel": {},
    "./DimensionModal": { DimensionModal: props => { dimensionProps = props; return React.createElement("div", null, "Dimension chart opened"); } },
    "./MobileSessionDrillPanel": {},
    "./DqlSharedPanel": {},
    "../ftrLinks": {},
    "./DeepDivePanel": { DeepDivePanel: ({ target }) => { deepDiveTarget = target; return React.createElement("div", null, "Deep Dive opened"); } },
    "./DeepDiveData": {},
    "../deepDiveAnalysis": require("../deepDiveAnalysis.ts"),
  };
  const filename = path.join(__dirname, "ExploreModal.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id] : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const root = createRoot(document.getElementById("root"));
  try {
    const frontendMetric = {
      label: "Duration", metricKey: "dt.frontend.user_action.duration", aggregation: "avg",
      drilldownDimensionFirstField: "geo.city.name", drilldownDimensionSecondField: "device.type",
      drilldownDimensionFirstLabel: "City", drilldownDimensionSecondLabel: "Device",
    };
    await act(async () => root.render(React.createElement(loaded.exports.ExploreModal, {
      metricKey: "dt.frontend.user_action.duration", metricLabel: "Duration",
      dimensionConfig: { dimensions: "frontend.name, page.name" }, heatMetrics: [frontendMetric], from: "now()-2h", to: "now()", onClose: () => {},
    })));
    const app = document.querySelector('section[aria-label="Dimension frontend.name"]');
    const page = document.querySelector('section[aria-label="Dimension page.name"]');
    assert.ok(app && page);
    assert.match(app.textContent, /App/);
    assert.doesNotMatch(app.textContent, /\/home/);
    assert.match(page.textContent, /\/home/);
    assert.doesNotMatch(page.textContent, /App/);
    assert.equal(queries.filter(query => query.includes("by:{displayName=toString(frontend.name)}")).length, 2);
    assert.equal(queries.filter(query => query.includes("by:{displayName=toString(arrayElement")).length, 2);
    await act(async () => [...page.querySelectorAll("button")].find(button => button.textContent === "Dimension").click());
    assert.equal(dimensionProps.firstTitle, "City");
    assert.equal(dimensionProps.secondTitle, "Device");
    assert.equal(dimensionProps.displayMode, "pie");
    assert.equal(dimensionProps.showPercentileSelector, true);
    assert.deepEqual((await dimensionProps.fetchGeo("P50")).map(item => item.name), ["Group"]);
    assert.deepEqual((await dimensionProps.fetchBrowser("P50")).map(item => item.name), ["Group"]);
    const chartQueries = queries.filter(query => query.includes("| summarize count = count()"));
    assert.match(chartQueries[0], /isNotNull\(page\.name\).* == "\/home"/);
    assert.match(chartQueries[0], /by: \{name = toString\(geo\.city\.name\)\}/);
    assert.match(chartQueries[1], /by: \{name = toString\(device\.type\)\}/);
    await act(async () => dimensionProps.onClose());
    await act(async () => [...page.querySelectorAll("button")].find(button => button.textContent === "Forecast").click());
    const history = queries.find(query => query.includes("makeTimeseries"));
    assert.equal(queries.filter(query => query.includes("makeTimeseries")).length, 3);
    assert.match(history, /isNotNull\(page\.name\).* == "\/home"/);
    assert.doesNotMatch(history, /frontend\.name ==/);
    assert.match(document.body.textContent, /Duration — page\.name: \/home/);
    await act(async () => [...page.querySelectorAll("button")].find(button => button.textContent === "Deep Dive").click());
    assert.deepEqual(deepDiveTarget, {
      label: "page.name: /home", entityId: undefined, entityField: "dt.smartscape.frontend",
      dimensionField: "page.name", dimensionValue: "/home", dimensionSource: "dt.smartscape.frontend",
    });
    await act(async () => root.render(React.createElement(loaded.exports.ExploreModal, {
      metricKey: "dt.frontend.user_action.duration", metricLabel: "Duration",
      dimensionConfig: { dimensions: "frontend.name, page.name, browser.name" }, from: "now()-2h", to: "now()", onClose: () => {},
    })));
    assert.match(document.querySelector('section[aria-label="Dimension browser.name"]').textContent, /Query failed: Unexpected query/);
    assert.match(document.querySelector('section[aria-label="Dimension frontend.name"]').textContent, /App/);
    assert.match(document.querySelector('section[aria-label="Dimension page.name"]').textContent, /\/home/);
    await act(async () => [...document.querySelector('section[aria-label="Dimension frontend.name"]').querySelectorAll("button")].find(button => button.textContent === "Dimension").click());
    assert.equal(dimensionProps.firstTitle, "Country");
    assert.equal(dimensionProps.secondTitle, "Browser");
    assert.deepEqual((await dimensionProps.fetchGeo("P50")).map(item => item.value), [5]);
    assert.match(queries.at(-1), /toString\(geo\.country\.iso_code\)/);
    await dimensionProps.fetchBrowser("P50");
    assert.match(queries.at(-1), /toString\(browser\.name\)/);
    await act(async () => dimensionProps.onClose());
    const hostMetric = {
      label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg", displayUnit: "pct",
      drilldownDimensionFirstField: "host.os", drilldownDimensionSecondField: "cloud.region",
      drilldownDimensionFirstLabel: "Operating system", drilldownDimensionSecondLabel: "Region",
    };
    await act(async () => root.render(React.createElement(loaded.exports.ExploreModal, {
      metricKey: hostMetric.metricKey, metricLabel: hostMetric.label, heatMetrics: [hostMetric],
      dimensionConfig: { dimensions: "dt.entity.host" }, from: "now()-2h", to: "now()", onClose: () => {},
    })));
    const host = document.querySelector('section[aria-label="Dimension dt.entity.host"]');
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Dimension").click());
    assert.equal(dimensionProps.displayMode, "bars");
    assert.equal(dimensionProps.firstTitle, "Operating system");
    assert.equal(dimensionProps.secondTitle, "Region");
    assert.deepEqual(await dimensionProps.fetchGeo("P50"), [{ name: "Group", value: 70 }]);
    assert.match(queries.at(-1), /by:\{dt\.entity\.host, host\.os\}/);
    assert.match(queries.at(-1), /toString\(dt\.entity\.host\) == "HOST-1"/);
    assert.equal(dimensionProps.formatValue(70), "70.00%");
    await act(async () => dimensionProps.onClose());
    await act(async () => root.render(React.createElement(loaded.exports.ExploreModal, {
      metricKey: "custom.metric", metricLabel: "Custom metric", heatMetrics: [{ label: "Custom metric", metricKey: "custom.metric", aggregation: "sum" }],
      dimensionConfig: { dimensions: "host.os" }, from: "now()-2h", to: "now()", onClose: () => {},
    })));
    const generic = document.querySelector('section[aria-label="Dimension host.os"]');
    await act(async () => [...generic.querySelectorAll("button")].find(button => button.textContent === "Dimension").click());
    assert.equal(dimensionProps.displayMode, "pie");
    await assert.rejects(dimensionProps.fetchGeo("P50"), /Configure both/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
