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
  const dqlQueries = [];
  let dqlRecords = [
    { displayName: "US", value: 100, numerator: 10, denominator: 10 },
    { displayName: "CA", value: 90, numerator: 9, denominator: 10 },
  ];
  let sessionCountError = false;
  let deepDiveTarget;
  let dimensionProps;
  let impactPanelProps;
  let intelligenceProps;
  let forecastProps;
  let dqlDrillProps;
  let simulationProps;
  let skillProps;
  const drillFilename = path.join(__dirname, "DqlDrillData.ts");
  const drillModule = new Module(drillFilename, module);
  drillModule.filename = drillFilename;
  drillModule.require = id => id === "@dynatrace-sdk/client-query" ? {} : require(id.endsWith("queries") || id.endsWith("constants") || id === "./HistoryChunkRetry" ? `${id}.ts` : id);
  drillModule._compile(ts.transpileModule(fs.readFileSync(drillFilename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, drillFilename);
  const dependencies = {
    "./PopupWindow": {
      PopupWindow: React.forwardRef(({ children, ...props }, ref) => React.createElement("div", { ...props, ref }, children)),
      PopupCloseButton: props => React.createElement("button", props),
      PopupStatusWindow: ({ children }) => React.createElement("div", null, children),
    },
    "@dynatrace-sdk/app-environment": { getEnvironmentUrl: () => "https://example.invalid" },
    "@dynatrace-sdk/react-hooks": { useDql: ({ query }) => {
      dqlQueries.push(query);
      return { isLoading: false, isError: false, isSuccess: true, data: { records: dqlRecords } };
    } },
    "../queries": require("../queries.ts"),
    "../constants": require("../constants.ts"),
    "./DqlDrillData": { usesMobileSessionRows: drillModule.exports.usesMobileSessionRows, executeDetailQuery: async (query, complete) => {
      queries.push(query);
      if (query.includes("sessions=countDistinctExact(dt.rum.session.id)")) {
        assert.equal(complete, true);
        if (sessionCountError) throw new Error("Session permission denied");
        return [{ displayName: "US", sessions: 42 }];
      }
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
      if (query.startsWith("timeseries") && query.includes("| fields val")) {
        if (query.includes("from:now()-2d")) return [{ val: [10, null, 20] }];
        const range = query.match(/from:("[^"]+"), to:("[^"]+")/);
        if (range) {
          const start = JSON.parse(range[1]), end = JSON.parse(range[2]);
          return [{ timeframe: { start, end }, val: Array((Date.parse(end) - Date.parse(start)) / 3600000).fill(70) }];
        }
        return [{ val: Array(48).fill(70) }];
      }
      if (query.startsWith("timeseries") && query.includes("| fields name=")) {
        assert.equal(complete, true);
        return [{ name: "Group", value: 70 }];
      }
      throw new Error("Unexpected query");
    } },
    "./SegmentQueryContext": { useDetailQuery: () => dependencies["./DqlDrillData"].executeDetailQuery },
    "./AnalysisWindowControl": {
      analysisWindow: (to, days) => {
        const end = require("../queries.ts").resolveDqlTimeframeEnd(to);
        return { from: JSON.stringify(new Date(end - days * 86400000).toISOString()), to: JSON.stringify(new Date(end).toISOString()) };
      },
      AnalysisWindowControl: () => null,
    },
    "./ForecastModal": { ForecastModal: props => {
      forecastProps = props;
      return React.createElement("div", { role: "status" }, props.label);
    } },
    "./KpiHeatmapPanel": {},
    "./DimensionModal": { DimensionModal: props => { dimensionProps = props; return React.createElement("div", null, "Dimension chart opened"); } },
    "./MobileSessionDrillPanel": { MobileSessionDrillPanel: props => {
      dqlDrillProps = props;
      return React.createElement("div", null, "Conversion details");
    } },
    "./ImpactPanel": { ImpactPanel: props => {
      impactPanelProps = props;
      return React.createElement("div", null, "Impact details");
    } },
    "./SimulationPanel": { SimulationPanel: props => {
      simulationProps = props;
      return React.createElement("div", null, "Simulation opened");
    } },
    "./FtrSkillPanel": { FtrSkillPanel: props => { skillProps = props; return React.createElement("div", null, "Skill preview"); } },
    "./DynatraceIntelligence": { DynatraceIntelligenceSection: props => {
      intelligenceProps = props;
      return React.createElement("section", { "data-testid": "dynatrace-intelligence", "aria-label": "Dynatrace Intelligence analysis" }, "Dynatrace Intelligence response");
    }, INTELLIGENCE_PRINT_STYLES: "print intelligence styles" },
    "./DqlSharedPanel": {},
    "../ftrLinks": require("../ftrLinks.ts"),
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
      personaLabel: "SRE", dimensionConfig: { dimensions: "frontend.name, page.name" }, heatMetrics: [frontendMetric], from: "now()-2h", to: "now()",
      bucketFrom: '"2026-12-11T12:00:00.000Z"', bucketTo: '"2026-12-11T12:05:00.000Z"', onClose: () => {},
    })));
    assert.ok(queries.some(query => query.includes('from:"2026-12-11T12:00:00.000Z"') && query.includes('to:"2026-12-11T12:05:00.000Z"')));
    assert.equal(document.querySelector('[aria-label="Show selected bucket"]').getAttribute("aria-pressed"), "true");
    await act(async () => document.querySelector('[aria-label="Show selected timeframe"]').click());
    assert.ok(queries.some(query => /from:"[^"]+".*to:"[^"]+"/s.test(query)));
    await act(async () => document.querySelector('[aria-label="Show selected bucket"]').click());
    let app = document.querySelector('section[aria-label="Dimension frontend.name"]');
    let page = document.querySelector('section[aria-label="Dimension page.name"]');
    assert.ok(app && page);
    await act(async () => [...app.querySelectorAll("button")].find(button => button.textContent === "Skills").click());
    assert.equal(skillProps.context.metric, "Duration");
    assert.equal(skillProps.context.row, "App");
    assert.equal(skillProps.context.dimension, "frontend.name");
    assert.equal(skillProps.context.from, '"2026-12-11T12:00:00.000Z"');
    await act(async () => skillProps.onClose());
    await act(async () => [...document.querySelector('section[aria-label="Dimension frontend.name"]').querySelectorAll("button")].find(button => button.textContent === "Impact").click());
    assert.equal(impactPanelProps.context.from, '"2026-12-11T12:00:00.000Z"');
    assert.equal(impactPanelProps.context.to, '"2026-12-11T12:05:00.000Z"');
    await act(async () => impactPanelProps.onClose());
    await act(async () => document.querySelector('[aria-label="Show selected timeframe"]').click());
    app = document.querySelector('section[aria-label="Dimension frontend.name"]');
    await act(async () => [...app.querySelectorAll("button")].find(button => button.textContent === "Impact").click());
    assert.ok(queries.some(query => query.includes(`from:${impactPanelProps.context.from}`) && query.includes(`to:${impactPanelProps.context.to}`)));
    await act(async () => impactPanelProps.onClose());
    await act(async () => document.querySelector('[aria-label="Show selected bucket"]').click());
    app = document.querySelector('section[aria-label="Dimension frontend.name"]');
    page = document.querySelector('section[aria-label="Dimension page.name"]');
    await act(async () => [...app.querySelectorAll("button")].find(button => button.textContent === "Simulate").click());
    assert.equal(simulationProps.context.to, undefined);
    assert.equal(simulationProps.context.bucketTo, undefined);
    await act(async () => simulationProps.onClose());
    assert.match(app.textContent, /App/);
    assert.doesNotMatch(app.textContent, /\/home/);
    assert.match(page.textContent, /\/home/);
    assert.doesNotMatch(page.textContent, /App/);
    assert.equal(queries.filter(query => query.includes("by:{displayName=toString(frontend.name)}")).length, 10);
    assert.equal(queries.filter(query => query.includes("by:{displayName=toString(arrayElement")).length, 10);
    await act(async () => [...page.querySelectorAll("button")].find(button => button.textContent === "Dimension").click());
    assert.equal(dimensionProps.firstTitle, "City");
    assert.equal(dimensionProps.secondTitle, "Device");
    assert.equal(dimensionProps.displayMode, "pie");
    assert.equal(dimensionProps.showPercentileSelector, true);
    assert.deepEqual((await dimensionProps.fetchGeo("P50", 30)).map(item => item.name), ["Group"]);
    assert.deepEqual((await dimensionProps.fetchBrowser("P50", 30)).map(item => item.name), ["Group"]);
    const chartQueries = queries.filter(query => query.includes("| summarize count = count()"));
    assert.match(chartQueries[0], /isNotNull\(page\.name\).* == "\/home"/);
    assert.match(chartQueries[0], /by: \{name = toString\(geo\.city\.name\)\}/);
    assert.match(chartQueries[0], /from:"2026-11-11T12:05:00.000Z", to:"2026-12-11T12:05:00.000Z"/);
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
    assert.deepEqual((await dimensionProps.fetchGeo("P50", 30)).map(item => item.value), [5]);
    assert.match(queries.at(-1), /toString\(geo\.country\.iso_code\)/);
    await dimensionProps.fetchBrowser("P50", 30);
    assert.match(queries.at(-1), /toString\(browser\.name\)/);
    await act(async () => dimensionProps.onClose());
    await act(async () => root.render(React.createElement(loaded.exports.ExploreModal, {
      metricKey: "dt.frontend.user_action.duration", metricLabel: "Duration",
      dimensionConfig: { dimensions: "frontend.name" }, from: "now()-2h", to: "now()", onClose: () => {},
      ftrPills: { order: ["impact", "forecast"], hidden: ["diagnose", "open"] },
    })));
    const customized = document.querySelector('section[aria-label="Dimension frontend.name"]');
    const customizedActions = [...customized.querySelectorAll("button")].map(button => button.textContent);
    assert.deepEqual(customizedActions.slice(0, 2), ["Impact", "Forecast"]);
    assert.ok(!customizedActions.includes("Diagnose") && !customizedActions.includes("Open in Dynatrace"));
    const hostMetric = {
      label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg", displayUnit: "pct",
      drilldownDimensionFirstField: "host.os", drilldownDimensionSecondField: "cloud.region",
      drilldownDimensionFirstLabel: "Operating system", drilldownDimensionSecondLabel: "Region",
    };
    await act(async () => root.render(React.createElement(loaded.exports.ExploreModal, {
      metricKey: hostMetric.metricKey, metricLabel: hostMetric.label, personaLabel: "SRE", heatMetrics: [hostMetric],
      dimensionConfig: { dimensions: "dt.entity.host" }, from: "now()-2h", to: "now()", onClose: () => {},
    })));
    const host = document.querySelector('section[aria-label="Dimension dt.smartscape.host"]');
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Simulate").click());
    assert.equal(simulationProps.context.target.dimensionValue, "HOST-1");
    assert.equal(simulationProps.context.metric.metricKey, "dt.host.cpu.usage");
    await act(async () => simulationProps.onClose());
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Dimension").click());
    assert.equal(dimensionProps.displayMode, "bars");
    assert.equal(dimensionProps.firstTitle, "Operating system");
    assert.equal(dimensionProps.secondTitle, "Region");
    assert.deepEqual(await dimensionProps.fetchGeo("P50", 30), [{ name: "Group", value: 70 }]);
    assert.match(queries.at(-1), /by:\{dt\.smartscape\.host, host\.os\}/);
    assert.match(queries.at(-1), /toString\(dt\.smartscape\.host\) == "HOST-1"/);
    assert.equal(dimensionProps.formatValue(70), "70.00%");
    await act(async () => dimensionProps.onClose());
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Diagnose").click());
    await act(async () => Promise.resolve());
    assert.ok(document.querySelector('[data-testid="dynatrace-intelligence"]'));
    assert.match(intelligenceProps.prompt, /SRE persona/);
    assert.match(intelligenceProps.prompt, /CPU/);
    assert.match(intelligenceProps.contextData, /Selected entity: Server/);
    assert.match(intelligenceProps.contextData, /HOST-1/);
    assert.match(intelligenceProps.contextData, /Timeframe:/);
    const printDocument = document.implementation.createHTMLDocument();
    window.open = () => ({ document: printDocument, print: () => {} });
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "📄 PDF").click());
    assert.match(printDocument.body.textContent, /Traffic Scaling/);
    assert.match(printDocument.body.textContent, /Dynatrace Intelligence response/);
    assert.ok(printDocument.querySelector('[aria-label="Dynatrace Intelligence analysis"]'));
    await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Forecast").click());
    await act(async () => Promise.resolve());
    const forecastHistory = await forecastProps.getRequeryData(2, 60);
    assert.equal(forecastHistory.length, 3);
    assert.ok(Number.isNaN(forecastHistory[1]), "missing hourly buckets must keep their place for model preparation");
    await act(async () => root.render(React.createElement(loaded.exports.ExploreModal, {
      metricKey: "custom.metric", metricLabel: "Custom metric", heatMetrics: [{ label: "Custom metric", metricKey: "custom.metric", aggregation: "sum" }],
      dimensionConfig: { dimensions: "host.os" }, from: "now()-2h", to: "now()", onClose: () => {},
    })));
    const generic = document.querySelector('section[aria-label="Dimension host.os"]');
    await act(async () => [...generic.querySelectorAll("button")].find(button => button.textContent === "Dimension").click());
    assert.equal(dimensionProps.displayMode, "pie");
    await assert.rejects(dimensionProps.fetchGeo("P50"), /Configure both/);
    const conversionMetric = {
      label: "Conversion Rate", metricKey: "", aggregation: "avg", type: "dql", displayUnit: "pct", warningThreshold: 95, criticalThreshold: 80,
      dimensionConfig: { dimensions: "geo.country.iso_code" },
      dqlQuery: `fetch user.events, from:\${from}, to:\${to}
| filter frontend.name == "Astroshop"
| filter dt.rum.user_type == "real_user"
| makeTimeseries sessions=countDistinctExact(dt.rum.session.id), converted=countDistinctExact(if(matchesPhrase(view.name, "/cart/checkout/") or matchesPhrase(page.name, "/cart/checkout/"), dt.rum.session.id)), interval:\${interval}
| fieldsAdd value=iCollectArray(if(sessions[] > 0, toDouble(coalesce(converted[], 0)) * 100.0 / toDouble(sessions[]), else:0.0))`,
    };
    await act(async () => root.render(React.createElement(loaded.exports.ConversionExploreModal, {
      metric: conversionMetric, from: "now()-2h", to: "now()", bucketFrom: '"2026-12-11T12:00:00.000Z"',
      bucketTo: '"2026-12-11T12:05:00.000Z"', interval: "5m", onClose: () => {},
      ftrPills: { order: ["impact", "forecast"], hidden: ["diagnose", "open"] },
    })));
    assert.equal(document.querySelector('[aria-label="Show selected bucket"]').getAttribute("aria-pressed"), "true");
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "Show breakdown").click());
    assert.ok(dqlQueries.at(-1).includes('from:"2026-12-11T12:00:00.000Z"'));
    assert.ok(dqlQueries.at(-1).includes('to:"2026-12-11T12:05:00.000Z"'));
    await act(async () => document.querySelector('[aria-label="Show selected timeframe"]').click());
    assert.match(dqlQueries.at(-1), /from:"[^"]+".*to:"[^"]+"/s);
    const usRow = [...document.querySelectorAll("div")].find(element => element.style.display === "grid" && element.firstElementChild?.textContent === "US");
    const caRow = [...document.querySelectorAll("div")].find(element => element.style.display === "grid" && element.firstElementChild?.textContent === "CA");
    assert.ok(usRow && caRow);
    const conversionRows = [...document.querySelectorAll("div")].filter(element => element.style.display === "grid" && ["US", "CA"].includes(element.firstElementChild?.textContent));
    assert.deepEqual(conversionRows.map(row => row.firstElementChild.textContent), ["CA", "US"]);
    assert.equal(usRow.children[1].textContent, "100.00%");
    assert.equal(usRow.children[1].style.color, "rgb(16, 185, 129)");
    assert.equal(caRow.children[1].style.color, "rgb(255, 240, 77)");
    assert.equal(usRow.children[1].style.textAlign, "right");
    assert.equal(caRow.children[1].style.textAlign, "right");
    const actionLabels = ["Forecast", "Deep Dive", "Baseline", "Heatmap", "Dimension", "Impact", "Anomaly", "Simulate"];
    const rowActions = [...document.querySelectorAll("button")].map(button => button.textContent);
    for (const label of actionLabels) assert.ok(rowActions.includes(label), `missing conversion row action: ${label}`);
    assert.deepEqual([...usRow.querySelectorAll("button")].map(button => button.textContent).slice(0, 2), ["Impact", "Forecast"]);
    assert.ok(!rowActions.includes("Diagnose"));
    assert.ok(!rowActions.includes("Cost Impact"));
    await act(async () => [...usRow.querySelectorAll("button")].find(button => button.textContent === "Simulate").click());
    assert.equal(simulationProps.context.target.row, "US");
    assert.equal(simulationProps.context.target.dimensions, "geo.country.iso_code");
    await act(async () => simulationProps.onClose());
    const impactButton = [...usRow.querySelectorAll("button")].find(button => button.textContent === "Impact");
    await act(async () => [...usRow.querySelectorAll("button")].find(button => button.textContent === "Skills").click());
    assert.equal(skillProps.context.metric, "Conversion Rate");
    assert.equal(skillProps.context.row, "US");
    await act(async () => skillProps.onClose());
    await act(async () => impactButton.click());
    assert.deepEqual(impactPanelProps.context.conversionCounts, { converted: 10, sessions: 10 });
    assert.equal(impactPanelProps.context.value, 100);
    const activeQuery = dqlQueries.at(-1);
    assert.ok(activeQuery.includes(`from:${impactPanelProps.context.from}`));
    assert.ok(activeQuery.includes(`to:${impactPanelProps.context.to}`));
    await act(async () => document.querySelector('[aria-label="Show selected bucket"]').click());
    assert.equal(impactPanelProps.context.from, '"2026-12-11T12:00:00.000Z"');
    assert.equal(impactPanelProps.context.to, '"2026-12-11T12:05:00.000Z"');
    assert.ok(dqlQueries.at(-1).includes(`from:${impactPanelProps.context.from}`));

    const customMetric = {
      label: "Custom DQL", metricKey: "", aggregation: "avg", type: "dql",
      drilldownQuery: `fetch user.events, from:\${from}, to:\${to}
| summarize value=count(), by:{displayName=frontend.name}`,
    };
    const queryModule = require("../queries.ts");
    const customQuery = queryModule.buildDqlDrilldownQuery(customMetric, "now()-2h", "now()", "5m");
    assert.ok(customQuery);
    await act(async () => root.render(React.createElement(loaded.exports.DqlExploreModal, {
      query: customQuery, metric: customMetric, from: "now()-2h", to: "now()",
      bucketFrom: '"2026-12-11T12:00:00.000Z"', bucketTo: '"2026-12-11T12:05:00.000Z"',
      bucketMs: 300000, onClose: () => {},
    })));
    assert.ok(dqlQueries.at(-1).includes('from:"2026-12-11T12:00:00.000Z"'));
    await act(async () => document.querySelector('[aria-label="Show selected timeframe"]').click());
    assert.match(dqlQueries.at(-1), /from:"[^"]+".*to:"[^"]+"/s);
    for (const metric of require("../constants.ts").DEFAULT_HEAT_METRICS.mobile) {
      await act(async () => root.render(React.createElement(loaded.exports.DqlExploreModal, {
        key: metric.label, query: "fetch user.sessions", metric: { ...metric, appScope: "US", appScopeType: "mobile" }, personaLabel: "Mobile Experience",
        from: "now()-2h", to: "now()", bucketMs: 300000, onClose: () => {},
      })));
      const row = [...document.querySelectorAll("div")].find(element => element.style.display === "grid" && element.firstElementChild?.textContent === "US");
      if (metric.label === "Errors per Active Session-Minute") {
        assert.equal(row.children[2].textContent, "42");
        assert.match(document.body.textContent, /Sessions/);
        assert.match(queries.at(-1), /"MOBILE_APPLICATION-"/);
      } else {
        assert.notEqual(row.children[2].textContent, "42");
      }
      await act(async () => [...row.querySelectorAll("button")].find(button => button.textContent === "Simulate").click());
      assert.equal(simulationProps.context.mobileSession, true);
      assert.equal(simulationProps.context.target.row, "US");
      await act(async () => simulationProps.onClose());
      await act(async () => [...row.querySelectorAll("button")].find(button => button.textContent === "Impact").click());
      assert.equal(impactPanelProps.context.mobileApp, "US", metric.label);
      assert.equal(impactPanelProps.context.mobileSession, false, metric.label);
      await act(async () => [...row.querySelectorAll("button")].find(button => button.textContent === "Diagnose").click());
      assert.equal(dqlDrillProps.personaLabel, "Mobile Experience");
    }
    const digitalError = require("../constants.ts").DEFAULT_HEAT_METRICS.digital.find(metric => metric.label === "Errors per Active Session-Minute");
    await act(async () => root.render(React.createElement(loaded.exports.DqlExploreModal, {
      key: "digital-error", query: "unused", metric: digitalError, from: "now()-2h", to: "now()",
      bucketFrom: '"2026-12-11T12:00:00.000Z"', bucketTo: '"2026-12-11T12:05:00.000Z"', onClose: () => {},
    })));
    let digitalRow = [...document.querySelectorAll("div")].find(element => element.style.display === "grid" && element.firstElementChild?.textContent === "US");
    assert.equal(digitalRow.children[2].textContent, "42");
    assert.equal(digitalRow.style.gridTemplateColumns, "subgrid");
    assert.equal(digitalRow.lastElementChild.style.flexWrap, "nowrap");
    assert.equal(digitalRow.parentElement.style.gridTemplateColumns, "minmax(120px, 1fr) 150px 70px max-content");
    assert.match(queries.at(-1), /from:"2026-12-11T12:00:00.000Z", to:"2026-12-11T12:05:00.000Z"/);
    assert.match(queries.at(-1), /"APPLICATION-"/);
    await act(async () => [...digitalRow.querySelectorAll("button")].find(button => button.textContent === "Impact").click());
    assert.equal(impactPanelProps.context.frontendApp, "US");
    assert.equal(impactPanelProps.context.mobileApp, undefined);
    await act(async () => impactPanelProps.onClose());
    sessionCountError = true;
    await act(async () => document.querySelector('[aria-label="Show selected timeframe"]').click());
    digitalRow = [...document.querySelectorAll("div")].find(element => element.style.display === "grid" && element.firstElementChild?.textContent === "US");
    assert.equal(digitalRow.children[2].textContent, "—");
    assert.match(document.body.textContent, /Session counts unavailable: Session permission denied/);
    sessionCountError = false;
    const networkMetric = require("../constants.ts").DEFAULT_HEAT_METRICS.network[0];
    const hostId = "HOST-1234567890ABCDEF";
    dqlRecords = [{ displayName: `Host [${hostId}]`, entityId: hostId, value: 10 }];
    await act(async () => root.render(React.createElement(loaded.exports.DqlExploreModal, {
      key: "network", query: "unused", metric: networkMetric, from: "now()-2h", to: "now()", onClose: () => {},
    })));
    const networkRow = [...document.querySelectorAll("div")].find(element => element.style.display === "grid" && element.firstElementChild?.textContent === `Host [${hostId}]`);
    await act(async () => [...networkRow.querySelectorAll("button")].find(button => button.textContent === "Impact").click());
    assert.equal(impactPanelProps.context.entityId, hostId);
    assert.equal(impactPanelProps.context.entityField, "dt.smartscape.host");
    await act(async () => [...networkRow.querySelectorAll("button")].find(button => button.textContent === "Simulate").click());
    assert.equal(simulationProps.context.target.entityId, hostId);
    assert.equal(simulationProps.context.target.entityField, "dt.smartscape.host");
    await act(async () => root.render(React.createElement(loaded.exports.DqlExploreModal, {
      key: "custom-host", query: "unused", metric: { ...networkMetric, drilldownQuery: "custom query" }, from: "now()-2h", to: "now()", onClose: () => {},
    })));
    const customHostRow = [...document.querySelectorAll("div")].find(element => element.style.display === "grid" && element.firstElementChild?.textContent === `Host [${hostId}]`);
    await act(async () => [...customHostRow.querySelectorAll("button")].find(button => button.textContent === "Impact").click());
    assert.equal(impactPanelProps.context.entityId, undefined);
    dqlRecords = [{ displayName: `Host [${hostId}]`, value: 10 }];
    await act(async () => root.render(React.createElement(loaded.exports.DqlExploreModal, {
      key: "missing-host", query: "unused", metric: networkMetric, from: "now()-2h", to: "now()", onClose: () => {},
    })));
    assert.match(document.body.textContent, /no valid host ID/);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
