const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

const filename = path.join(__dirname, "ImpactData.ts");
const loaded = new Module(filename, module);
loaded.filename = filename;
let executeQuery = async () => [];
loaded.require = id => {
  if (id === "./DqlDrillData") return { executeDetailQuery: (...args) => executeQuery(...args) };
  if (id === "../queries" || id === "../impactAnalysis" || id === "../constants") return require(`${id}.ts`);
  if (id === "../deepDiveContext") return require("../deepDiveContext.ts");
  return require(id);
};
loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
  },
}).outputText, filename);
const { chooseImpactTimelineInterval, traverseImpactTopology, mobileFrontendIdentityQuery, parseFrontendIdentity, fetchImpactData, fetchServiceCalls, databaseCallingServicesQuery, parseDatabaseCallingServices } = loaded.exports;
const parseMobileFrontendIdentity = records => parseFrontendIdentity(records, "mobile");

const rootId = "SERVICE-0000000000000001";

test("impact evidence and topology use the supplied scoped executor", async () => {
  const queries = [];
  const scoped = async query => { queries.push(query); return []; };
  executeQuery = async () => { throw new Error("Unscoped query used"); };
  try {
    const metric = { label: "Errors", metricKey: "dt.service.request.failure_count", aggregation: "sum" };
    const result = await fetchImpactData({ metric, heatMetrics: [], row: "Service", entityId: rootId, entityField: "dt.smartscape.service", from: "now()-1h", to: "now()" }, 1, scoped);
    assert.ok(queries.length >= 3);
    assert.equal(result.topology.status, "available");
    assert.equal(result.serviceTraffic.status, "available");
    assert.equal(result.serviceCalls.status, "available");
  } finally { executeQuery = async () => []; }
});

test("service call join retries by callee without changing caller denominators or timeframe", async () => {
  const ids = [rootId, "SERVICE-0000000000000002", "SERVICE-0000000000000003"];
  const queries = [];
  executeQuery = async (query, complete) => {
    queries.push(query);
    assert.equal(complete, true);
    assert.equal((query.match(/from:"start", to:"end"/g) ?? []).length, 3);
    const right = query.split("| join [")[1].split("| fields")[0];
    const callees = ids.filter(id => right.includes(id));
    if (callees.length > 1) throw new Error("JOIN_RIGHT_TABLE_SIZE");
    const denominator = query.split("| join [")[2];
    for (const id of ids) assert.ok(denominator.includes(id));
    return [{ callerId: rootId, callerName: "Caller", calleeId: callees[0], calleeName: callees[0], calls: 10, observedRequests: 7, callerRequests: 100, failures: 1, knownFailures: 10 }];
  };
  try {
    const result = await fetchServiceCalls(ids, '"start"', '"end"');
    assert.equal(queries.length, 5);
    assert.deepEqual(new Set(result.map(call => call.calleeId)), new Set(ids));
    assert.ok(result.every(call => call.callerRequests === 100 && call.observedRequests === 7));
    executeQuery = async () => { throw new Error("JOIN_RIGHT_TABLE_SIZE"); };
    await assert.rejects(() => fetchServiceCalls([rootId], '"start"', '"end"'), /one service.*Narrow the timeframe/);
    executeQuery = async () => { throw new Error("Permission denied"); };
    await assert.rejects(() => fetchServiceCalls(ids, '"start"', '"end"'), /Permission denied/);
  } finally { executeQuery = async () => []; }
});

test("database callers are scoped to the selected row and validate service evidence", () => {
  const query = databaseCallingServicesQuery('postgresql / "db"', "now()-1h", "now()");
  assert.ok(query.includes('== "postgresql / \\"db\\""'));
  assert.match(query, /isNotNull\(dt\.smartscape\.service\)/);
  assert.deepEqual(parseDatabaseCallingServices([{ id: rootId, name: "API", spans: "5" }]), {
    services: [{ id: rootId, name: "API", spans: 5 }], truncated: false,
  });
  assert.throws(() => parseDatabaseCallingServices([{ id: "HOST-0000000000000001", spans: 1 }]), /invalid/);
  assert.throws(() => parseDatabaseCallingServices([{ id: rootId, spans: 1 }, { id: rootId, spans: 2 }]), /invalid/);
  assert.throws(() => parseDatabaseCallingServices([{ id: rootId, spans: -1 }]), /invalid/);
  const many = Array.from({ length: 26 }, (_, index) => ({ id: `SERVICE-${String(index).padStart(16, "0")}`, spans: 26 - index }));
  const result = parseDatabaseCallingServices(many);
  assert.equal(result.services.length, 25);
  assert.equal(result.truncated, true);
});

test("database impact uses only an observed service as the topology root", async () => {
  const metric = require("../constants.ts").DEFAULT_HEAT_METRICS.dba[1];
  const second = "SERVICE-0000000000000002";
  const queries = [];
  executeQuery = async query => {
    queries.push(query);
    if (query.startsWith("fetch spans") && query.includes("by:{id=toString(dt.smartscape.service)}"))
      return [{ id: rootId, name: "API", spans: 10 }, { id: second, name: "Web", spans: 5 }];
    return [];
  };
  try {
    const target = { metric, heatMetrics: [], row: "postgresql / products", from: "now()-1h", to: "now()" };
    const result = await fetchImpactData(target);
    assert.equal(result.entityId, rootId);
    assert.equal(result.databaseServices.data.services.length, 2);
    assert.equal(result.topology.status, "available");
    assert.ok(queries.some(query => query.startsWith("smartscapeEdges") && query.includes(rootId)));
    queries.length = 0;
    const chosen = await fetchImpactData({ ...target, databaseServiceId: second });
    assert.equal(chosen.entityId, second);
    assert.ok(queries.some(query => query.startsWith("smartscapeEdges") && query.includes(second)));
    queries.length = 0;
    const missing = await fetchImpactData({ ...target, databaseServiceId: "SERVICE-0000000000000003" });
    assert.equal(missing.topology.status, "unavailable");
    assert.ok(!queries.some(query => query.startsWith("smartscapeEdges")));
    queries.length = 0;
    const custom = await fetchImpactData({ ...target, metric: { ...metric, drilldownQuery: "custom" } });
    assert.equal(custom.databaseServices, undefined);
    assert.ok(!queries.some(query => query.startsWith("smartscapeEdges")));
    executeQuery = async () => [];
    const empty = await fetchImpactData(target);
    assert.equal(empty.topology.status, "unavailable");
    assert.match(empty.topology.reason, /No database spans/);
    executeQuery = async () => { throw new Error("caller query failed"); };
    const failed = await fetchImpactData(target);
    assert.equal(failed.databaseServices.status, "error");
    assert.match(failed.topology.reason, /caller query failed/);
  } finally { executeQuery = async () => []; }
});

test("mobile identity accepts missing IDs only with one verified frontend", () => {
  const entityId = "FRONTEND-0000000000000001";
  assert.deepEqual(parseMobileFrontendIdentity([{ entityId, entityCount: 1, missing: 0, events: 3 }]), { entityId, events: 3, missing: 0 });
  assert.deepEqual(parseMobileFrontendIdentity([{ entityId, entityCount: "1", missing: "1", events: "3" }]), { entityId, events: 3, missing: 1 });
  assert.throws(() => parseMobileFrontendIdentity([{ entityCount: 0, missing: 0, events: 0 }]), /No mobile events/);
  assert.throws(() => parseMobileFrontendIdentity([]), /No mobile events/);
  assert.throws(() => parseMobileFrontendIdentity([{ entityId, entityCount: 2, missing: 0, events: 3 }]), /exactly one frontend/);
  assert.throws(() => parseMobileFrontendIdentity([{ entityCount: 0, missing: 3, events: 3 }]), /exactly one frontend/);
  assert.throws(() => parseMobileFrontendIdentity([{ entityId, entityCount: 1, missing: 3, events: 3 }]), /invalid evidence/);
  assert.throws(() => parseMobileFrontendIdentity([{ entityId: rootId, entityCount: 1, missing: 0, events: 3 }]), /exactly one frontend/);
  assert.throws(() => parseMobileFrontendIdentity([{ entityId, entityCount: "", missing: 0, events: 3 }]), /invalid evidence/);
  assert.throws(() => parseMobileFrontendIdentity([{ entityId, entityCount: 1, missing: -1, events: 3 }]), /invalid evidence/);
  assert.throws(() => parseMobileFrontendIdentity([{ entityId, entityCount: 1, missing: 4, events: 3 }]), /invalid evidence/);
  assert.match(mobileFrontendIdentityQuery('app"one', "now()-1h", "now()"), /frontend\.name == "app\\"one"/);
  assert.match(mobileFrontendIdentityQuery("App", "now()-1h", "now()"), /frontend\.type == "mobile"/);
  assert.match(mobileFrontendIdentityQuery("App", "now()-1h", "now()"), /takeFirst\(toString\(dt\.smartscape\.frontend\)\)/);
});

test("mobile impact loads recorded session evidence and related service analysis using a verified frontend", async () => {
  const frontend = "FRONTEND-0000000000000001";
  const service = "SERVICE-0000000000000002";
  const queries = [];
  executeQuery = async query => {
    queries.push(query);
    if (query.startsWith("fetch user.events")) return [{ entityId: frontend, entityCount: "1", missing: "1", events: "3" }];
    if (query.startsWith("fetch user.sessions")) return [{ sessions: 10, errors: 4, errorCoverage: 10, crashes: 1, crashCoverage: 10 }];
    if (query.startsWith("smartscapeEdges")) return [{ source: frontend, target: service, neighbor: service, name: "API", relationship: "calls" }];
    return [];
  };
  try {
    const result = await fetchImpactData({ metric: { label: "Errors" }, heatMetrics: [], row: "App", mobileApp: "App", from: "now()-1h", to: "now()" });
    assert.equal(result.entityId, frontend);
    assert.deepEqual(result.mobileIdentity, { entityId: frontend, events: 3, missing: 1 });
    assert.equal(result.mobile.status, "available");
    assert.equal(result.mobile.data.errors, 4);
    assert.equal(result.topology.status, "available");
    assert.equal(result.topology.data.edges.length, 1);
    assert.equal(result.serviceTraffic.status, "available");
    const serviceQuery = queries.find(query => query.startsWith("timeseries"));
    assert.ok(serviceQuery);
    assert.match(serviceQuery, new RegExp(service));
    assert.doesNotMatch(serviceQuery, new RegExp(frontend));
  } finally { executeQuery = async () => []; }
});

test("web error-intensity Impact verifies its app before loading topology and related services", async () => {
  const frontend = "FRONTEND-0000000000000001";
  const service = "SERVICE-0000000000000002";
  const queries = [];
  const metric = require("../constants.ts").DEFAULT_HEAT_METRICS.digital.find(item => item.label === "Errors per Active Session-Minute");
  const execute = async (query, complete) => {
    queries.push(query);
    assert.equal(complete, true);
    if (query.startsWith("fetch user.events")) return [{ entityId: frontend, entityCount: 1, missing: 1, events: 3 }];
    if (query.startsWith("smartscapeEdges")) return [{ source: frontend, target: service, neighbor: service, name: "API", relationship: "calls" }];
    return [];
  };
  const target = { metric, heatMetrics: [], row: 'App"one', frontendApp: 'App"one', from: "now()-1h", to: "now()" };
  const result = await fetchImpactData(target, 1, execute);
  assert.deepEqual(result.frontendIdentity, { entityId: frontend, events: 3, missing: 1 });
  assert.equal(result.entityId, frontend);
  assert.equal(result.topology.status, "available");
  assert.equal(result.topology.data.edges.length, 1);
  assert.equal(result.serviceTraffic.status, "available");
  assert.equal(result.mobile.status, "unavailable");
  assert.match(queries[0], /frontend\.name == "App\\"one"/);
  assert.match(queries[0], /"APPLICATION-"/);
  assert.match(queries[0], /dt\.rum\.user_type != "synthetic"/);
  assert.ok(queries.some(query => query.startsWith("smartscapeEdges") && query.includes(frontend)));
  assert.ok(queries.some(query => query.startsWith("timeseries") && query.includes(service)));

  const failedQueries = [];
  const ambiguous = await fetchImpactData(target, 1, async query => {
    failedQueries.push(query);
    return [{ entityId: frontend, entityCount: 2, missing: 0, events: 3 }];
  });
  assert.equal(ambiguous.topology.status, "error");
  assert.match(ambiguous.topology.reason, /exactly one frontend/);
  assert.equal(ambiguous.entityId, undefined);
  assert.ok(!failedQueries.some(query => query.startsWith("smartscapeEdges")));
  const denied = await fetchImpactData(target, 1, async () => { throw new Error("Identity query denied"); });
  assert.equal(denied.topology.status, "error");
  assert.match(denied.topology.reason, /Identity query denied/);
  assert.throws(() => parseFrontendIdentity([{ entityId: null, entityCount: 0, missing: 0, events: 0 }], "web"), /No web events/);
});

test("conflicting mobile frontend IDs do not trigger topology analysis", async () => {
  executeQuery = async query => {
    if (query.startsWith("fetch user.events")) return [{ entityId: "FRONTEND-0000000000000001", entityCount: 2, missing: 1, events: 3 }];
    if (query.startsWith("fetch user.sessions")) return [{ sessions: 10, errors: 4, errorCoverage: 10, crashes: 1, crashCoverage: 10 }];
    throw new Error("Unexpected topology or service query");
  };
  try {
    const result = await fetchImpactData({ metric: { label: "Sessions" }, heatMetrics: [], row: "App", mobileApp: "App", from: "now()-1h", to: "now()" });
    assert.equal(result.topology.status, "error");
    assert.match(result.topology.reason, /exactly one frontend/);
    assert.equal(result.entityId, undefined);
    assert.equal(result.mobile.status, "available");
  } finally { executeQuery = async () => []; }
});

test("mobile identity query failures are visible without suppressing session impact", async () => {
  executeQuery = async query => {
    if (query.startsWith("fetch user.events")) throw new Error("Identity query denied");
    if (query.startsWith("fetch user.sessions")) return [{ sessions: 10, errors: 4, errorCoverage: 10, crashes: 1, crashCoverage: 10 }];
    throw new Error("Unexpected query");
  };
  try {
    const result = await fetchImpactData({ metric: { label: "Sessions" }, heatMetrics: [], row: "App", mobileApp: "App", from: "now()-1h", to: "now()" });
    assert.equal(result.topology.status, "error");
    assert.match(result.topology.reason, /Identity query denied/);
    assert.equal(result.mobile.status, "available");
  } finally { executeQuery = async () => []; }
});

test("topology traversal continues past two hops, batches large frontiers, and stops on cycles", async () => {
  const firstHop = Array.from({ length: 51 }, (_, index) =>
    `SERVICE-${String(index + 10).padStart(16, "0")}`);
  const deeper = "SERVICE-0000000000000062";
  const deepest = "HOST-0000000000000063";
  const relationships = [
    ...firstHop.map(id => ({ source: rootId, target: id, relationship: "calls" })),
    { source: firstHop[50], target: deeper, relationship: "calls" },
    { source: deeper, target: deepest, relationship: "runs_on" },
    { source: deepest, target: deeper, relationship: "cycle" },
  ];
  const batchSizes = [];
  const result = await traverseImpactTopology(rootId, async entityIds => {
    batchSizes.push(entityIds.length);
    return relationships
      .filter(edge => entityIds.includes(edge.source) || entityIds.includes(edge.target))
      .map(edge => ({
        ...edge,
        neighbor: entityIds.includes(edge.source) ? edge.target : edge.source,
        name: entityIds.includes(edge.source) ? edge.target : edge.source,
      }));
  });

  assert.ok(batchSizes.every(size => size <= 10));
  assert.ok(batchSizes.includes(1) && batchSizes.includes(10));
  assert.equal(result.edges.find(edge => edge.target === deeper)?.depth, 2);
  assert.equal(result.edges.find(edge => edge.target === deepest)?.depth, 3);
  assert.equal(result.edges.find(edge => edge.relationship === "cycle"), undefined);
  assert.equal(result.edges.length, relationships.length - 1);
});

test("topology traverses incoming and outgoing calls across host and service entities", async () => {
  const root = "HOST-0000000000000001";
  const upstream = "HOST-0000000000000002";
  const downstream = "HOST-0000000000000003";
  const service = "SERVICE-0000000000000004";
  const calls = [
    { source: upstream, target: root },
    { source: root, target: downstream },
    { source: downstream, target: service },
  ];
  const result = await traverseImpactTopology(root, async ids => calls
    .filter(edge => ids.includes(edge.source) || ids.includes(edge.target))
    .map(edge => ({ ...edge, neighbor: ids.includes(edge.source) ? edge.target : edge.source, name: "neighbor", relationship: "calls" })));
  assert.ok(result.edges.some(edge => edge.source === upstream && edge.target === root && edge.depth === 1));
  assert.ok(result.edges.some(edge => edge.source === root && edge.target === downstream && edge.depth === 1));
  assert.ok(result.edges.some(edge => edge.source === downstream && edge.target === service && edge.depth === 2));
});

test("host topology does not query host IDs as service metrics", async () => {
  const host = "HOST-0000000000000001";
  executeQuery = async query => {
    if (query.startsWith("smartscapeEdges")) return [];
    if (query.includes("dt.host.cpu.usage") || query.includes("fetch user.events")) return [];
    throw new Error(`Unexpected query: ${query}`);
  };
  try {
    const result = await fetchImpactData({ metric: { label: "CPU" }, heatMetrics: [], row: "Host", entityId: host, entityField: "dt.smartscape.host", from: "now()-1h", to: "now()" });
    assert.equal(result.serviceTraffic.status, "unavailable");
    assert.equal(result.serviceCalls.status, "unavailable");
  } finally { executeQuery = async () => []; }
});

test("classic IDs are not used as Smartscape topology roots", async () => {
  const calls = [];
  executeQuery = async query => { calls.push(query); return []; };
  try {
    const result = await fetchImpactData({ metric: { label: "Network" }, heatMetrics: [], row: "Device", entityId: "CUSTOM_DEVICE-0000000000000001", entityField: "dt.entity.custom_device", from: "now()-1h", to: "now()" });
    assert.equal(result.topology.status, "unavailable");
    assert.match(result.topology.reason, /classic entity ID/);
    assert.ok(calls.every(query => !query.startsWith("smartscapeEdges")));
  } finally { executeQuery = async () => []; }
});

test("topology uses a three-hop first pass, supports deeper exploration, and excludes storage edges", async () => {
  const chain = Array.from({ length: 5 }, (_, index) => ({
    source: `SERVICE-${String(index + 1).padStart(16, "0")}`,
    target: `SERVICE-${String(index + 2).padStart(16, "0")}`,
    relationship: "calls",
  }));
  const root = chain[0].source;
  const load = async entityIds => [
    ...chain.filter(edge => entityIds.includes(edge.source) || entityIds.includes(edge.target))
      .map(edge => ({ ...edge, neighbor: entityIds.includes(edge.source) ? edge.target : edge.source, name: "service" })),
    ...entityIds.filter(id => id === root).map(id => ({
      source: id, target: "DISK-0000000000000009", relationship: "uses", neighbor: "DISK-0000000000000009", name: "volume",
    })),
  ];
  const firstPass = await traverseImpactTopology(root, load);
  const expanded = await traverseImpactTopology(root, load, 8);

  assert.equal(firstPass.maxHops, 3);
  assert.equal(firstPass.edges.length, 3);
  assert.equal(firstPass.unexpandedFrontier, true);
  assert.equal(firstPass.edges.some(edge => edge.neighbor.startsWith("DISK-")), false);
  assert.equal(expanded.edges.length, 5);
  assert.equal(expanded.edges.at(-1).depth, 5);
  assert.equal(expanded.unexpandedFrontier, false);
});

test("topology stops at the global edge budget and reports that analysis was truncated", async () => {
  const relationships = Array.from({ length: 501 }, (_, index) => {
    const target = `SERVICE-${String(index + 2).padStart(16, "0")}`;
    return { source: rootId, target, relationship: "calls", neighbor: target, name: target };
  });
  const result = await traverseImpactTopology(rootId, async () => relationships);

  assert.equal(result.edges.length, 500);
  assert.equal(result.edgeBudgetReached, true);
  assert.equal(result.maxEdges, 500);
});

test("topology accepts Smartscape entity types containing digits", async () => {
  const pod = "K8S_POD-0000000000000002";
  const result = await traverseImpactTopology(rootId, async entityIds => entityIds.includes(rootId) ? [{
    source: rootId, target: pod, neighbor: pod, name: "pod", relationship: "runs_on",
  }] : []);

  assert.equal(result.edges.length, 1);
  assert.equal(result.edges[0].neighbor, pod);
});

test("hop trend intervals keep selected timeframes to a manageable number of buckets", () => {
  const hour = 60 * 60 * 1000;
  assert.equal(chooseImpactTimelineInterval(2 * hour), "5m");
  assert.equal(chooseImpactTimelineInterval(12 * hour), "1h");
  assert.equal(chooseImpactTimelineInterval(7 * 24 * hour), "6h");
  assert.equal(chooseImpactTimelineInterval(30 * 24 * hour), "1d");
  assert.throws(() => chooseImpactTimelineInterval(0), /valid timeframe/);
});
