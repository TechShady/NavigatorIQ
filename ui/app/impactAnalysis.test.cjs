const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  buildHostProcessCpuQuery,
  buildServiceTrafficQuery,
  buildEntitySessionImpactQuery,
  buildServiceCallQuery,
  buildServiceLatencyTimelineQuery,
  buildServiceTrafficTimelineQuery,
  parseImpactCohorts,
  parseServiceLatencySeries,
  parseServiceCalls,
  parseServiceTrafficSeries,
  priorityForMetric,
} = require("./impactAnalysis.ts");

test("cohort parser validates both populations and their conversion counts", () => {
  const cohorts = parseImpactCohorts([{
    affectedSessions: 100,
    affectedConverted: 40,
    baselineSessions: 100,
    baselineConverted: 50,
    affectedInstances: 80,
    baselineInstances: 90,
  }]);
  assert.deepEqual(cohorts, {
    affectedSessions: 100,
    affectedConverted: 40,
    baselineSessions: 100,
    baselineConverted: 50,
    affectedInstances: 80,
    baselineInstances: 90,
  });
  assert.equal(parseImpactCohorts([{ affectedSessions: 2, affectedConverted: 3, baselineSessions: 4, baselineConverted: 1 }]), undefined);
  assert.equal(parseImpactCohorts([{ selectedSessions: 10, selectedConverted: 2, baselineSessions: 10 }]), undefined);
});

test("priority respects threshold direction and leaves incomplete threshold pairs unrated", () => {
  const metric = { warningThreshold: 80, criticalThreshold: 60 };
  assert.equal(priorityForMetric(metric, 55), "critical");
  assert.equal(priorityForMetric(metric, 75), "warning");
  assert.equal(priorityForMetric(metric, 90), "normal");
  assert.equal(priorityForMetric({ warningThreshold: 60, criticalThreshold: 80 }, 85), "critical");
  assert.equal(priorityForMetric({ warningThreshold: 60 }, 85), "unrated");
});

test("impact query builders require verified identities and link service spans by parent span", () => {
  assert.throws(() => buildHostProcessCpuQuery("host-name", "now()-1h", "now()"), /verified Dynatrace entity ID/);
  assert.throws(() => buildServiceCallQuery(["SERVICE-1"], "now()-1h", "now()"), /verified Dynatrace entity IDs/);
  const query = buildServiceCallQuery(["SERVICE-0123456789ABCDEF"], "now()-1h", "now()");
  const hostQuery = buildHostProcessCpuQuery("HOST-0123456789ABCDEF", "now()-1h", "now()");
  assert.match(hostQuery, /by:\{dt\.smartscape\.host, dt\.smartscape\.process\}/);
  assert.match(hostQuery, /getNodeName\(dt\.smartscape\.process\)/);
  for (const statement of [query, hostQuery, buildServiceTrafficQuery(["SERVICE-0123456789ABCDEF"], "a", "b"), buildEntitySessionImpactQuery("service", "SERVICE-0123456789ABCDEF", "a", "b")]) {
    assert.doesNotMatch(statement, /entityName\(|dt\.entity\.(service|host|process_group_instance)/);
  }
  assert.match(query, /clientSpanId=span\.id/);
  assert.match(query, /parentSpanId=span\.parent_id/);
  assert.match(query, /clientSpanId == right\.parentSpanId/);
  assert.match(query, /fieldsAdd calleeId=right\.calleeId, calleeName=right\.calleeName, failed=right\.failed/);
  assert.doesNotMatch(query, /fields:\{parentSpanId/);
  assert.match(query, /sort failures desc, observedRequests desc, calls desc/);
  assert.match(query, /observedRequests=countDistinct\(trace\.id\)/);
  assert.match(query, /callerRequests=countDistinct\(trace\.id\)/);
  assert.match(query, /callerRequests=right\.callerRequests/);
  const ids = ["SERVICE-0123456789ABCDEF", "SERVICE-1123456789ABCDEF"];
  const narrowed = buildServiceCallQuery(ids, "a", "b", [ids[1]]);
  assert.ok(narrowed.split("| join [")[0].includes(ids[0]));
  assert.ok(!narrowed.split("| join [")[1].includes(ids[0]));
  assert.ok(narrowed.split("| join [")[2].includes(ids[0]));
  assert.throws(() => buildServiceCallQuery([ids[0]], "a", "b", [ids[1]]), /selected service set/);
});

test("service-call evidence validates request coverage and retains trace failure counts", () => {
  const call = {
    callerId: "SERVICE-0123456789ABCDEF",
    callerName: "Checkout",
    calleeId: "SERVICE-1123456789ABCDEF",
    calleeName: "Payments",
    calls: 60,
    callerRequests: 100,
    observedRequests: 50,
    failures: 10,
    knownFailures: 40,
  };
  assert.deepEqual(parseServiceCalls([call]), [call]);
  assert.throws(() => parseServiceCalls([{ ...call, observedRequests: 101 }]), /incomplete or invalid evidence/);
  assert.throws(() => parseServiceCalls([{ ...call, knownFailures: 9 }]), /incomplete or invalid evidence/);
});

test("hop trend queries are bounded to validated services and supported intervals", () => {
  const ids = ["SERVICE-0123456789ABCDEF", "SERVICE-1123456789ABCDEF"];
  const traffic = buildServiceTrafficTimelineQuery(ids, "now()-2d", "now()", "1h");
  assert.match(traffic, /timeseries requests=sum\(dt\.service\.request\.count\)/);
  assert.match(traffic, /interval:1h/);
  assert.match(traffic, /limit 2/);
  assert.throws(() => buildServiceTrafficTimelineQuery(ids, "now()-1h", "now()", "1h | limit 0"), /Unsupported service timeline interval/);

  const latency = buildServiceLatencyTimelineQuery(ids, "now()-2d", "now()", "1h");
  assert.match(latency, /fetch spans/);
  assert.match(latency, /percentile\(toDouble\(duration\) \/ 1000000\.0, 95\)/);
  assert.match(latency, /samples=count\(\)/);
  assert.match(latency, /limit 2/);
});

test("hop timeline parsers preserve missing bins and reject misaligned series", () => {
  const id = "SERVICE-0123456789ABCDEF";
  assert.deepEqual(parseServiceTrafficSeries([{
    serviceId: id, requests: [10, null, 20], failures: [1, null, 2],
  }]), [{ serviceId: id, requests: [10, null, 20], failures: [1, null, 2] }]);
  assert.throws(() => parseServiceTrafficSeries([{
    serviceId: id, requests: [10, 20], failures: [1],
  }]), /incomplete or invalid/);
  assert.deepEqual(parseServiceLatencySeries([{
    serviceId: id, p95Ms: [12.5, null], samples: [25, 0],
  }]), [{ serviceId: id, p95Ms: [12.5, null], samples: [25, 0] }]);
});
