const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildImpactGraphModel } = require("./impactGraph.ts");

const rootId = "SERVICE-0000000000000001";
const serviceId = "SERVICE-0000000000000002";
const hostId = "HOST-0000000000000003";

test("blast-radius graph lays out verified multi-hop relationships around the selected entity", () => {
  const model = buildImpactGraphModel([
    { source: rootId, target: serviceId, neighbor: serviceId, name: "Checkout", relationship: "calls", depth: 1 },
    { source: hostId, target: serviceId, neighbor: hostId, name: "Web host", relationship: "runs_on", depth: 2 },
  ], rootId, "Checkout service");

  assert.deepEqual(model.nodes.map(node => [node.id, node.depth]), [
    [rootId, 0],
    [serviceId, 1],
    [hostId, 2],
  ]);
  assert.deepEqual([model.nodes[0].x, model.nodes[0].y], [400, 210]);
  assert.equal(model.edges.length, 2);
  assert.equal(model.totalRelatedNodes, 2);
  assert.equal(model.shownRelatedNodes, 2);
});

test("blast-radius graph lays out third-hop entities on successively deeper rings", () => {
  const thirdHopId = "SERVICE-0000000000000004";
  const model = buildImpactGraphModel([
    { source: rootId, target: serviceId, neighbor: serviceId, name: "Checkout", relationship: "calls", depth: 1 },
    { source: serviceId, target: hostId, neighbor: hostId, name: "Web host", relationship: "runs_on", depth: 2 },
    { source: hostId, target: thirdHopId, neighbor: thirdHopId, name: "Cluster", relationship: "belongs_to", depth: 3 },
  ], rootId, "Checkout service");
  const radii = model.nodes.slice(1).map(node => Math.hypot(node.x - 400, node.y - 210));

  assert.deepEqual(model.nodes.map(node => node.depth), [0, 1, 2, 3]);
  assert.ok(radii[0] < radii[1] && radii[1] < radii[2]);
  assert.equal(model.edges.length, 3);
});

test("blast-radius graph annotates first-hop services with traced request coverage and measured failure rates", () => {
  const model = buildImpactGraphModel([
    { source: rootId, target: serviceId, neighbor: serviceId, name: "Checkout", relationship: "calls", depth: 1 },
  ], rootId, "Root service", {
    serviceCalls: [{
      callerId: rootId, callerName: "Root", calleeId: serviceId, calleeName: "Checkout",
      calls: 50, callerRequests: 100, observedRequests: 50, failures: 5, knownFailures: 40,
    }],
    serviceTraffic: [{
      serviceId, serviceName: "Checkout", requests: 200, failures: 20,
    }],
  });

  assert.equal(model.nodes[1].callCoverage, 0.5);
  assert.equal(model.nodes[1].failureRate, 0.1);
});

test("blast-radius graph represents deeper hops when the visual node limit is reached", () => {
  const edges = Array.from({ length: 20 }, (_, index) => {
    const id = `SERVICE-${String(index + 2).padStart(16, "0")}`;
    return { source: rootId, target: id, neighbor: id, name: `Service ${index}`, relationship: "calls", depth: 1 };
  });
  edges.push({ source: edges[0].target, target: hostId, neighbor: hostId, name: "Web host", relationship: "runs_on", depth: 2 });
  const model = buildImpactGraphModel(edges, rootId, "Root service");

  assert.equal(model.totalRelatedNodes, 21);
  assert.equal(model.shownRelatedNodes, 18);
  assert.ok(model.nodes.some(node => node.depth === 2));
  assert.ok(model.edges.some(edge => edge.depth === 2));
  assert.equal(model.totalRelatedEdges, 21);
  assert.ok(model.shownRelatedEdges < model.totalRelatedEdges);
});

test("blast-radius graph prioritizes high-failure services and preserves the path to deeper nodes", () => {
  const edges = Array.from({ length: 20 }, (_, index) => {
    const id = `SERVICE-${String(index + 2).padStart(16, "0")}`;
    return { source: rootId, target: id, neighbor: id, name: `Service ${index}`, relationship: "calls", depth: 1 };
  });
  const criticalId = edges[19].target;
  const model = buildImpactGraphModel(edges, rootId, "Root service", {
    serviceCalls: [{
      callerId: rootId, callerName: "Root", calleeId: criticalId, calleeName: "Service 19",
      calls: 80, callerRequests: 100, observedRequests: 90, failures: 40, knownFailures: 50,
    }],
  });

  assert.equal(model.shownRelatedNodes, 18);
  assert.ok(model.nodes.some(node => node.id === criticalId));
  assert.ok(model.edges.some(edge => edge.target === criticalId));
});

test("blast-radius graph rejects malformed hop relationships", () => {
  assert.throws(() => buildImpactGraphModel([
    { source: rootId, target: serviceId, neighbor: hostId, name: "Host", relationship: "calls", depth: 1 },
  ], rootId, "Root service"), /invalid hop relationship/);
});
