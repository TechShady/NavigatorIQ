const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  aggregateImpactHopTraffic,
  eligibleP95Latency,
  getImpactHopDepths,
  rankImpactServiceCalls,
  summarizeImpactHops,
} = require("./impactHopAnalysis.ts");

const rootId = "SERVICE-0000000000000001";
const firstHop = "SERVICE-0000000000000002";
const secondHop = "SERVICE-0000000000000003";
const hostId = "HOST-0000000000000004";
const edges = [
  { source: rootId, target: firstHop, neighbor: firstHop, name: "Checkout", relationship: "calls", depth: 1 },
  { source: firstHop, target: secondHop, neighbor: secondHop, name: "Payments", relationship: "calls", depth: 2 },
  { source: firstHop, target: hostId, neighbor: hostId, name: "Host", relationship: "runs_on", depth: 2 },
];
const calls = [
  { callerId: rootId, callerName: "Root", calleeId: firstHop, calleeName: "Checkout", calls: 40, callerRequests: 100, observedRequests: 50, failures: 15, knownFailures: 40 },
  { callerId: firstHop, callerName: "Checkout", calleeId: secondHop, calleeName: "Payments", calls: 20, callerRequests: 50, observedRequests: 25, failures: 5, knownFailures: 18 },
];
const traffic = [
  { serviceId: firstHop, serviceName: "Checkout", requests: 100, failures: 20 },
  { serviceId: secondHop, serviceName: "Payments", requests: 200, failures: 10 },
];

test("hop depths and summaries keep trace coverage separate from service failure rates", () => {
  const depths = getImpactHopDepths(rootId, edges);
  assert.deepEqual([...depths], [[rootId, 0], [firstHop, 1], [secondHop, 2], [hostId, 2]]);
  assert.deepEqual(summarizeImpactHops(rootId, edges, calls, traffic), [
    {
      depth: 1, entityCount: 1, serviceCount: 1, relationshipCount: 1, observedCallPaths: 1,
      measuredRequests: 100, measuredFailures: 20, measuredFailureRate: 0.2, bestTraceCoverage: 0.5,
    },
    {
      depth: 2, entityCount: 2, serviceCount: 1, relationshipCount: 2, observedCallPaths: 1,
      measuredRequests: 200, measuredFailures: 10, measuredFailureRate: 0.05, bestTraceCoverage: 0.5,
    },
  ]);
});

test("ranked paths attach separate trace and service-metric evidence", () => {
  const rows = rankImpactServiceCalls(rootId, edges, calls, traffic);
  assert.equal(rows[0].callerId, rootId);
  assert.equal(rows[0].hop, 1);
  assert.equal(rows[0].traceCoverage, 0.5);
  assert.equal(rows[0].traceFailureRate, 0.375);
  assert.equal(rows[0].serviceFailureRate, 0.2);
});

test("hop traffic aggregates aligned arrays without turning missing bins into zero", () => {
  const result = aggregateImpactHopTraffic(rootId, edges, [
    { serviceId: firstHop, requests: [10, null, 20], failures: [1, null, 2] },
    { serviceId: secondHop, requests: [5, 5, null], failures: [0, 1, null] },
  ]);
  assert.deepEqual(result, [
    { depth: 1, requests: [10, null, 20], failures: [1, null, 2], failureRate: [0.1, null, 0.1] },
    { depth: 2, requests: [5, 5, null], failures: [0, 1, null], failureRate: [0, 0.2, null] },
  ]);
});

test("P95 latency is hidden for buckets without the minimum trace sample count", () => {
  assert.deepEqual(eligibleP95Latency({
    serviceId: firstHop, p95Ms: [12, 18, null], samples: [20, 19, 40],
  }), [12, null, null]);
});
