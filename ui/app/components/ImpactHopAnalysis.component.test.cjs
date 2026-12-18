const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const React = require("react");
const { act } = React;
const { JSDOM } = require("jsdom");
const { buildImpactGraphModel } = require("../impactGraph.ts");

test("expanded hop analysis renders its five evidence modules and supports node selection", async () => {
  const dom = new JSDOM("<div id='root'></div>");
  global.window = dom.window;
  global.document = dom.window.document;
  global.navigator = dom.window.navigator;
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = require("react-dom/client");
  const rootId = "SERVICE-0000000000000001";
  const serviceId = "SERVICE-0000000000000002";
  const edges = [{ source: rootId, target: serviceId, neighbor: serviceId, name: "Payments", relationship: "calls", depth: 1 }];
  const calls = [{
    callerId: rootId, callerName: "Root", calleeId: serviceId, calleeName: "Payments",
    calls: 30, callerRequests: 50, observedRequests: 25, failures: 2, knownFailures: 20,
  }];
  const traffic = [{ serviceId, serviceName: "Payments", requests: 100, failures: 4 }];
  const graph = buildImpactGraphModel(edges, rootId, "Root", { serviceCalls: calls, serviceTraffic: traffic });
  const execute = async () => [];
  const dependencies = {
    "./SegmentQueryContext": { useDetailQuery: () => execute },
    "./ImpactData": {
      fetchImpactHopTrends: async () => ({
        interval: "5m", startMs: 1000, endMs: 2000,
        traffic: { status: "available", data: [{ serviceId, requests: [10, 20], failures: [1, 2] }] },
        latency: { status: "available", data: [{ serviceId, p95Ms: [12, 15], samples: [20, 25] }] },
      }),
    },
  };
  const filename = path.join(__dirname, "ImpactHopAnalysis.tsx");
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = id => Object.hasOwn(dependencies, id) ? dependencies[id]
    : id === "../impactHopAnalysis" ? require("../impactHopAnalysis.ts")
      : require(id);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true },
  }).outputText, filename);
  const root = createRoot(document.getElementById("root"));
  try {
    await act(async () => root.render(React.createElement(loaded.exports.ImpactHopAnalysis, {
      context: { entityId: rootId, from: "now()-2h", to: "now()" },
      topology: { edges, maxHops: 3, maxEdges: 500, edgeBudgetReached: false, unexpandedFrontier: false },
      graph, serviceCalls: calls, serviceTraffic: traffic,
    })));
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
    const text = document.body.textContent;
    for (const section of ["Hop summary", "Interactive hop flow", "Ranked paths and hotspots", "Per-hop trends", "Evidence and confidence", "P95 server-span latency by service"])
      assert.ok(text.includes(section), `expected expanded analysis section: ${section}`);
    await act(async () => document.querySelector('[aria-label="Select Payments, hop 1"]').dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
    assert.ok(document.body.textContent.includes("Payments · Hop 1"));
    assert.ok(document.body.textContent.includes("4 failed of 100 measured requests"));
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    delete global.window;
    delete global.document;
    delete global.navigator;
    delete global.IS_REACT_ACT_ENVIRONMENT;
  }
});
