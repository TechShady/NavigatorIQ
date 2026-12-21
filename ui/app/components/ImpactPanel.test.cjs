const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");

test("expanded hop analysis is opt-in and can be collapsed", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const rootId = "SERVICE-0000000000000001";
  const relatedId = "SERVICE-0000000000000002";
  const requests = [];
  const data = {
    topology: { status: "available", data: {
      edges: [{ source: rootId, target: relatedId, neighbor: relatedId, name: "Payments", relationship: "calls", depth: 1 }],
      maxHops: 3, maxEdges: 500, edgeBudgetReached: false, unexpandedFrontier: false,
    } },
    processes: { status: "unavailable", reason: "not a host" },
    serviceTraffic: { status: "available", data: [] },
    serviceCalls: { status: "available", data: [] },
    sessions: { status: "unavailable", reason: "no session evidence" },
    mobile: { status: "unavailable", reason: "not mobile" },
    cohorts: { status: "unavailable", reason: "no cohort" },
  };
  const execute = async () => [];
  const dependencies = {
    "../queries": require("../queries.ts"),
    "./AnalysisWindowControl": {
      analysisWindow: (to, days) => {
        const end = to === "now()" ? Date.now() : Date.parse(to.replace(/^"|"$/g, ""));
        return { from: JSON.stringify(new Date(end - days * 86400000).toISOString()), to: JSON.stringify(new Date(end).toISOString()) };
      },
      AnalysisWindowControl: ({ onChange }) => React.createElement("button", { onClick: () => onChange(60) }, "60 days"),
    },
    "./PopupWindow": {
      PopupWindow: React.forwardRef(({ children, ...props }, ref) => React.createElement("div", { ...props, ref }, children)),
      PopupCloseButton: props => React.createElement("button", props),
    },
    "./ImpactData": {
      DEFAULT_IMPACT_HOPS: 3,
      MAX_IMPACT_HOPS: 8,
      fetchImpactData: async context => { requests.push(context); return data; },
      getImpactAovMetric: () => undefined,
    },
    "./ImpactHopAnalysis": {
      ImpactHopAnalysis: () => React.createElement("div", { "data-testid": "expanded-hop-analysis" }, "Expanded analysis"),
    },
    "./SegmentQueryContext": { useDetailQuery: () => execute },
    "../conversionValue": {},
  };
  const filename = path.join(__dirname, "ImpactPanel.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id]
    : id === "../impactGraph" ? require("../impactGraph.ts")
      : id === "../impactAnalysis" ? require("../impactAnalysis.ts")
        : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(loaded.exports.ImpactPanel, {
      context: {
        metric: { label: "Errors", metricKey: "dt.service.request.failure_count", warningThreshold: 10, criticalThreshold: 20 },
        heatMetrics: [], row: "Root service", value: 25, from: "now()-2h", to: "now()",
        entityId: rootId, entityName: "Root service", entityField: "dt.entity.service",
      },
      onClose: () => {},
    })));
    await act(async () => Promise.resolve());
    assert.equal(Date.parse(JSON.parse(requests[0].to)) - Date.parse(JSON.parse(requests[0].from)), 30 * 86400000);
    await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent === "60 days").click());
    assert.equal(Date.parse(JSON.parse(requests.at(-1).to)) - Date.parse(JSON.parse(requests.at(-1).from)), 60 * 86400000);
    assert.equal(document.querySelector('[data-testid="expanded-hop-analysis"]'), null);
    const expand = [...document.querySelectorAll("button")].find(button => button.textContent === "Expand hop analysis");
    assert.ok(expand);
    await act(async () => expand.click());
    assert.ok(document.querySelector('[data-testid="expanded-hop-analysis"]'));
    const printDocument = document.implementation.createHTMLDocument();
    window.open = () => ({ document: printDocument, print: () => {} });
    await act(async () => document.querySelector('[aria-label="Export Impact as PDF"]').click());
    assert.match(printDocument.body.textContent, /Root service/);
    assert.match(printDocument.body.textContent, /Smartscape blast radius/);
    assert.match(printDocument.body.textContent, /Expanded analysis/);
    assert.ok(printDocument.querySelector("svg"));
    assert.doesNotMatch(printDocument.body.textContent, /Collapse hop analysis/);
    const collapse = [...document.querySelectorAll("button")].find(button => button.textContent === "Collapse hop analysis");
    assert.ok(collapse);
    await act(async () => collapse.click());
    assert.equal(document.querySelector('[data-testid="expanded-hop-analysis"]'), null);

    const frontend = "FRONTEND-0000000000000003";
    data.entityId = frontend;
    data.mobileIdentity = { entityId: frontend, events: 313000, missing: 359 };
    data.topology.data.edges = [{ source: frontend, target: relatedId, neighbor: relatedId, name: "Payments", relationship: "calls", depth: 1 }];
    const mobileContext = { metric: { label: "Errors" }, heatMetrics: [], row: "Mobile app", mobileApp: "Mobile app", from: "now()-1h", to: "now()" };
    await act(async () => root.render(React.createElement(loaded.exports.ImpactPanel, { context: mobileContext, onClose: () => {} })));
    assert.match(document.body.textContent, /Incomplete frontend attribution:.*359 of .* mobile events/);
    assert.match(document.body.textContent, /these unattributed events may belong to a different frontend/);
    assert.ok(document.querySelector('[aria-label^="Smartscape blast radius centered on"]'));
    const mobilePrintDocument = document.implementation.createHTMLDocument();
    window.open = () => ({ document: mobilePrintDocument, print: () => {} });
    await act(async () => document.querySelector('[aria-label="Export Impact as PDF"]').click());
    assert.match(mobilePrintDocument.body.textContent, /Incomplete frontend attribution:.*359 of .* mobile events/);

    delete data.mobileIdentity;
    data.frontendIdentity = { entityId: frontend, events: 100, missing: 3 };
    const webContext = { metric: { label: "Errors" }, heatMetrics: [], row: "Web app", frontendApp: "Web app", from: "now()-1h", to: "now()" };
    await act(async () => root.render(React.createElement(loaded.exports.ImpactPanel, { context: webContext, onClose: () => {} })));
    assert.match(document.body.textContent, /Incomplete frontend attribution:.*3 of 100 web events/);
    assert.ok(document.querySelector('[aria-label^="Smartscape blast radius centered on Web app;"]'));
    delete data.frontendIdentity;
    data.topology = { status: "unavailable", reason: "No verified frontend" };
    await act(async () => root.render(React.createElement(loaded.exports.ImpactPanel, { context: { ...webContext, from: "now()-2h" }, onClose: () => {} })));
    assert.match(document.body.textContent, /Smartscape blast radius/);
    assert.match(document.body.textContent, /No verified frontend/);
    data.topology = { status: "available", data: {
      edges: [{ source: frontend, target: relatedId, neighbor: relatedId, name: "Payments", relationship: "calls", depth: 1 }],
      maxHops: 3, maxEdges: 500, edgeBudgetReached: false, unexpandedFrontier: false,
    } };
    data.mobileIdentity = { entityId: frontend, events: 313000, missing: 359 };
    data.topology.data.edges = [];
    await act(async () => root.render(React.createElement(loaded.exports.ImpactPanel, { context: { ...mobileContext, from: "now()-2h" }, onClose: () => {} })));
    assert.match(document.body.textContent, /Incomplete frontend attribution/);
    assert.match(document.body.textContent, /No Smartscape relationships were returned/);
    data.mobileIdentity.missing = 0;
    await act(async () => root.render(React.createElement(loaded.exports.ImpactPanel, { context: { ...mobileContext, from: "now()-3h" }, onClose: () => {} })));
    assert.doesNotMatch(document.body.textContent, /Incomplete frontend attribution/);

    const host = "HOST-0000000000000001", upstream = "HOST-0000000000000002", downstream = "HOST-0000000000000003";
    data.entityId = host;
    delete data.mobileIdentity;
    data.topology.data.edges = [
      { source: upstream, target: host, neighbor: upstream, name: "Upstream host", relationship: "calls", depth: 1 },
      { source: host, target: downstream, neighbor: downstream, name: "Downstream host", relationship: "calls", depth: 1 },
    ];
    await act(async () => root.render(React.createElement(loaded.exports.ImpactPanel, {
      context: { metric: { label: "CPU" }, heatMetrics: [], row: "Focus host", entityId: host, entityField: "dt.entity.host", from: "now()-2h", to: "now()" },
      onClose: () => {},
    })));
    assert.match(document.body.textContent, /Upstream host → calls → Focus host/);
    assert.match(document.body.textContent, /Focus host → calls → Downstream host/);
    assert.match(document.body.textContent, /connections may include mixed-direction paths/);
    const lines = [...document.querySelectorAll('svg[aria-label^="Smartscape blast radius"] line')];
    assert.equal(lines.length, 2);
    assert.ok(lines.every(line => line.getAttribute("marker-end") === "url(#impact-blast-arrowhead)"));
    assert.match(lines[0].textContent, new RegExp(`${upstream} → calls → ${host}`));
    assert.match(lines[1].textContent, new RegExp(`${host} → calls → ${downstream}`));

    data.entityId = rootId;
    data.databaseServices = { status: "available", data: { services: [
      { id: rootId, name: "API", spans: 10 }, { id: relatedId, name: "Web", spans: 5 },
    ], truncated: true } };
    data.topology.data.edges = [{ source: rootId, target: relatedId, neighbor: relatedId, name: "Web", relationship: "calls", depth: 1 }];
    const databaseContext = { metric: { label: "DB Errors" }, heatMetrics: [], row: "postgres / orders", from: "now()-1h", to: "now()" };
    await act(async () => root.render(React.createElement(loaded.exports.ImpactPanel, { context: databaseContext, onClose: () => {} })));
    assert.match(document.body.textContent, /service-centered blast radius/);
    assert.match(document.body.textContent, /top 25 services/);
    assert.ok(document.querySelector('[aria-label^="Smartscape blast radius centered on API;"]'));
    const selector = document.querySelector('[aria-label="Database calling service"]');
    data.entityId = relatedId;
    data.topology.data.edges = [{ source: relatedId, target: rootId, neighbor: rootId, name: "API", relationship: "calls", depth: 1 }];
    await act(async () => { selector.value = relatedId; selector.dispatchEvent(new window.Event("change", { bubbles: true })); });
    assert.equal(requests.at(-1).databaseServiceId, relatedId);
    assert.ok(document.querySelector('[aria-label^="Smartscape blast radius centered on Web;"]'));
    data.databaseServices = { status: "available", data: { services: [], truncated: false } };
    data.topology = { status: "unavailable", reason: "No database spans with verified calling-service IDs" };
    delete data.entityId;
    await act(async () => root.render(React.createElement(loaded.exports.ImpactPanel, { context: { ...databaseContext, from: "now()-2h" }, onClose: () => {} })));
    assert.match(document.body.textContent, /No database spans with verified calling-service IDs/);
    assert.ok(!document.querySelector('[aria-label="Database calling service"]'));
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
