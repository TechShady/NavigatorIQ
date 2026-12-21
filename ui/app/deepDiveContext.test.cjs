const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  countExposure, isCountMetric, isImpactTopologyRelationship, overlappingProblems, parseRelatedEntities, parseRetainedProblems, supportsProblemIdentity, topologyNeighborhoodQuery,
} = require("./deepDiveContext.ts");

const start = Date.parse("2026-11-01T00:00:00Z");
const hour = 3600000;

test("problem overlap uses full half-open intervals, including earlier starts and ongoing problems", () => {
  const problems = parseRetainedProblems([
    { id: "earlier", title: "Slowdown", start: new Date(start - hour).toISOString(), end: new Date(start + hour).toISOString(), status: "CLOSED" },
    { id: "active", start: new Date(start + hour).toISOString(), end: null, status: "ACTIVE" },
  ], start + 4 * hour);
  assert.deepEqual(overlappingProblems(problems, start, start + hour).map(p => p.id), ["earlier"]);
  assert.deepEqual(overlappingProblems(problems, start + hour, start + 2 * hour).map(p => p.id), ["active"]);
  assert.deepEqual(overlappingProblems(problems, start + 4 * hour, start + 5 * hour), []);
  assert.equal(problems[1].ongoing, true);
});

test("invalid or truncated problem evidence cannot become a negative overlap finding", () => {
  assert.throws(() => parseRetainedProblems([{ id: "broken", start: new Date(start).toISOString(), status: "CLOSED" }], start + hour), /invalid interval/);
  assert.throws(() => parseRetainedProblems(Array(10001).fill({}), start + hour), /incomplete/);
  assert.equal(supportsProblemIdentity({ label: "SERVICE-ABCDEF0123456789" }), false);
  assert.equal(supportsProblemIdentity({ label: "Service", entityId: "SERVICE-ABCDEF0123456789" }), true);
  assert.equal(supportsProblemIdentity({ label: "Pod", entityId: "K8S_POD-ABCDEF0123456789" }), true);
  assert.equal(supportsProblemIdentity({ label: "Service", entityId: "smartscape-uuid" }), false);
});

test("measured counts include only elevated buckets and retain missing coverage", () => {
  const series = { label: "Requests", scope: "Entity: checkout", values: [100, 4, null, 2, 50] };
  const events = [false, true, true, true, null];
  assert.deepEqual(countExposure(series, events), { label: "Requests", scope: series.scope, total: 6, covered: 2, expected: 3 });
  assert.equal(countExposure(series, events, 2, 3).covered, 0);
  assert.throws(() => countExposure({ ...series, values: [1] }, events), /align/);
  assert.throws(() => countExposure({ ...series, values: [0, -1, null, 2, 0] }, events), /negative/);
  assert.equal(isCountMetric({ aggregation: "avg", displayUnit: "count" }), false);
  assert.equal(isCountMetric({ aggregation: "sum", displayUnit: "count", type: "ratio" }), false);
  assert.equal(isCountMetric({ aggregation: "sum", displayUnit: "count" }), true);
});

test("topology requires identities and accepts bounded edge batches larger than the old 200-edge cutoff", () => {
  assert.throws(() => parseRelatedEntities([{ name: "checkout" }]), /identities/);
  const many = Array.from({ length: 201 }, (_, index) => ({
    source: `SERVICE-${String(index + 1).padStart(16, "0")}`,
    target: `SERVICE-${String(index + 2).padStart(16, "0")}`,
    neighbor: `SERVICE-${String(index + 2).padStart(16, "0")}`,
    relationship: "calls",
    sourceType: "SERVICE",
    targetType: "SERVICE",
  }));
  assert.equal(parseRelatedEntities(many).length, 201);
  assert.deepEqual(parseRelatedEntities([{ source: "a", target: "b", neighbor: "b", relationship: "calls" }]), [
    { source: "a", target: "b", neighbor: "b", name: "b", relationship: "calls" },
  ]);
  const query = topologyNeighborhoodQuery(["SERVICE-0000000000000001"], start, start + hour);
  assert.match(query, /source_type/);
  assert.match(query, /target_type/);
  assert.match(query, /smartscapeEdges "calls"/);
  assert.match(query, /relationship="calls"/);
  assert.match(query, /\| append \[/);
  assert.match(query, /limit 501/);
  assert.doesNotMatch(query, /type ==|relationship=type/);
  assert.doesNotMatch(query, /DISK|VOLUME|NETWORK_INTERFACE/);
  assert.ok(topologyNeighborhoodQuery(["K8S_POD-0000000000000001"], start, start + hour).includes('smartscapeEdges "calls"'));
  const batchIds = Array.from({ length: 10 }, (_, index) => `SERVICE-${String(index + 1).padStart(16, "0")}`);
  const boundedQuery = topologyNeighborhoodQuery(batchIds, start, start + hour);
  assert.equal((boundedQuery.match(/toSmartscapeId\(/g) ?? []).length, 200);
  assert.throws(() => topologyNeighborhoodQuery([...batchIds, "SERVICE-0000000000000011"], start, start + hour), /at most 10 entity IDs/);
  assert.equal(isImpactTopologyRelationship({
    source: "SERVICE-0000000000000001", target: "HOST-0000000000000002", neighbor: "HOST-0000000000000002", name: "host", relationship: "runs_on",
  }), true);
  assert.equal(isImpactTopologyRelationship({
    source: "FRONTEND-0000000000000001", target: "SERVICE-0000000000000002", neighbor: "SERVICE-0000000000000002", name: "service", relationship: "calls",
  }), true);
  assert.equal(isImpactTopologyRelationship({
    source: "HOST-0000000000000001", target: "HOST-0000000000000002", neighbor: "HOST-0000000000000002", name: "host", relationship: "calls",
  }), true);
  assert.equal(isImpactTopologyRelationship({
    source: "CUSTOM_DEVICE-0000000000000001", target: "SERVICE-0000000000000002", neighbor: "SERVICE-0000000000000002", name: "service", relationship: "calls",
  }), true);
  assert.match(query, /smartscapeEdges "calls"[\s\S]*?\| filter in\(source_id,[^\n]+ or in\(target_id,[^\n]+\n\| fields /);
  assert.doesNotMatch(query, /\| filter true/);
  assert.equal(isImpactTopologyRelationship({
    source: "HOST-0000000000000001", target: "HOST-0000000000000002", neighbor: "HOST-0000000000000002", name: "peer host", relationship: "belongs_to",
  }), true);
  assert.equal(isImpactTopologyRelationship({
    source: "HOST-0000000000000001", target: "DISK-0000000000000002", neighbor: "DISK-0000000000000002", name: "Disk", relationship: "uses",
  }), false);
});
