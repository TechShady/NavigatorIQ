const { test } = require("node:test");
const assert = require("node:assert/strict");
const { QueryExecutionClient } = require("@dynatrace-sdk/client-query");
const { DEFAULT_HEAT_METRICS, SESSION_ERROR_RATE_LABEL } = require("./constants.ts");
const { buildEntityBreakdownQuery, buildFrontendBreakdownQuery, buildFrontendErrorCohortComparisonQuery, buildFrontendHistoryQuery, buildMetricDimensionQuery, followTheRedDimensions, parseFrontendDimensionRecords, parseMetricDimensionRecords } = require("./queries.ts");
const { summarizeDrillHistory } = require("./drillHistory.ts");
const { buildDqlDrilldownQuery, parseDqlDrilldownRecords, isMobileSessionDrilldown, getMobileErrorDrilldownFrontend, buildMobileErrorDetailQuery, mobileSessionHistoryWindow, buildMobileSessionDetailQuery, parseMobileSessionHistory, buildDqlDetailQuery, parseDqlHistory, resolveDqlTimeframeEnd, dqlHistoryChunks, aggregateDqlDimensions } = require("./queries.ts");

test("heat series retains only valid returned timestamps for its actual array", () => {
  const { parseDqlHeatResult, parseCustomHeat } = require("./queries.ts");
  const metric = { label: "Crashes", metricKey: "", type: "dql", aggregation: "sum" };
  const timeframe = { start: new Date("2026-12-11T00:00:00Z"), end: new Date("2026-12-11T00:20:00Z") };
  const expected = { startMs: timeframe.start.getTime(), endMs: timeframe.end.getTime() };
  assert.deepEqual(parseDqlHeatResult([{ value: [1, 2, 3, 4], timeframe }], metric).timeframe, expected);
  assert.deepEqual(parseCustomHeat([{ m0: [1, 2, 3, 4], timeframe }], [{ ...metric, type: "standard" }])[0].timeframe, expected);
  assert.equal(parseDqlHeatResult([{ value: [1, 2, 3, 4] }], metric).timeframe, undefined);
  assert.equal(parseDqlHeatResult([{ value: [1, 2, 3, 4], timeframe: { start: "invalid", end: timeframe.end } }], metric).timeframe, undefined);
  assert.equal(parseDqlHeatResult([{ value: 1, timeframe }, { value: 2, timeframe }], metric).timeframe, undefined);
  const mobileErrorRate = DEFAULT_HEAT_METRICS.mobile.find(item => item.label === SESSION_ERROR_RATE_LABEL);
  assert.equal(parseDqlHeatResult([], mobileErrorRate), null);
  assert.deepEqual(parseDqlHeatResult([{ value: [null, 1], timeframe }], mobileErrorRate).timeline, [0, 1]);
});

test("Digital application scope filters supported metrics and rejects unmapped custom metrics", () => {
  const { scopeDigitalMetrics, buildCustomHeatQuery, buildDqlHeatQuery, digitalExpQuery, digitalTimelapseQuery, buildFrontendGroupedHistoryQuery, buildFrontendAffectedHistoryQuery } = require("./queries.ts");
  const frontend = { label: "LCP", metricKey: "dt.frontend.web.page.largest_contentful_paint", aggregation: "avg", displayUnit: "µs->ms", warningThreshold: 2500 };
  const custom = { label: "Conversion", metricKey: "", type: "dql", aggregation: "avg", dqlQuery: "fetch bizevents, from:${from}, to:${to}\n| filter event.type == \"a\"\n| makeTimeseries value=count(), interval:${interval}" };
  assert.deepEqual(scopeDigitalMetrics([frontend, custom], "").metrics, [frontend, custom]);
  const scoped = scopeDigitalMetrics([frontend, custom, { ...frontend, label: "CPU", metricKey: "dt.host.cpu.usage" }], 'App "A"');
  assert.deepEqual(scoped.unavailable, ["Conversion", "CPU"]);
  const expected = `frontend.name == ${JSON.stringify('App "A"')}`;
  assert.ok(buildCustomHeatQuery(scoped.metrics, "a", "b", "5m").includes(expected));
  assert.ok(digitalExpQuery("a", "b", 'App "A"').includes(expected));
  assert.ok(digitalTimelapseQuery("a", "b", "5m", 'App "A"').includes(expected));
  assert.ok(buildFrontendBreakdownQuery(frontend.metricKey, "LCP", "page.name", "a", "b", 'App "A"').includes(expected));
  assert.ok(buildFrontendHistoryQuery(frontend.metricKey, "LCP", "page.name", "p", "a", "b", "5m", 'App "A"').includes(expected));
  assert.ok(buildFrontendGroupedHistoryQuery(frontend.metricKey, "LCP", "page.name", ["p"], "a", "b", "5m", 'App "A"').includes(expected));
  assert.ok(buildFrontendAffectedHistoryQuery(scoped.metrics[0], "page.name", "p", "browser.name", "a", "b", "5m").includes(expected));
  assert.ok(buildMetricDimensionQuery(scoped.metrics[0], "page.name", "p", "browser.name", "a", "b", 1).includes(expected));
  const mapped = { ...custom, appFilterField: "event.provider", appFilterValue: 'provider "A"' };
  const mappedScope = scopeDigitalMetrics([mapped], "A").metrics[0];
  const query = buildDqlHeatQuery(mappedScope, "a", "b", "5m");
  assert.ok(query.includes(`| filter event.provider == ${JSON.stringify(mapped.appFilterValue)}\n| filter event.type`));
  assert.ok(buildDqlDetailQuery("fetch bizevents, from:${from}, to:${to}\n| filter session == ${row}\n| makeTimeseries value=count(), interval:${interval}", "row", "a", "b", "5m", mappedScope).includes(`event.provider == ${JSON.stringify(mapped.appFilterValue)}`));
  assert.deepEqual(scopeDigitalMetrics([{ ...mapped, appFilterField: "bad | filter true" }], "A").unavailable, ["Conversion"]);
  assert.deepEqual(scopeDigitalMetrics([{ ...mapped, dqlQuery: "fetch bizevents\n| summarize value=count()\n| filter ${appFilter}" }], "A").unavailable, ["Conversion"]);
  assert.deepEqual(scopeDigitalMetrics([{ ...mapped, dqlQuery: "fetch bizevents\n| append [fetch logs]" }], "A").unavailable, ["Conversion"]);
  assert.deepEqual(scopeDigitalMetrics([{ ...mapped, dqlQuery: "fetch bizevents\n| filter ${appFilter}\n| append [fetch logs]" }], "A").unavailable, ["Conversion"]);
  const special = { ...mappedScope, appFilterValue: "price$&total" };
  assert.ok(buildDqlHeatQuery(special, "a", "b", "5m").includes('event.provider == "price$&total"'));
  assert.throws(() => buildDqlDetailQuery("fetch bizevents, from:${from}, to:${to}\n| summarize value=count()\n| filter ${appFilter} and session == ${row}", "row", "a", "b", undefined, mappedScope), /application filter/);
});

test("Digital Experience includes the session-normalized error metric after Errors", () => {
  const { buildDqlHeatQuery, buildDqlDrilldownQuery, scopeDigitalMetrics } = require("./queries.ts");
  const { resolvePersonaHeatMetrics } = require("./constants.ts");
  const metrics = DEFAULT_HEAT_METRICS.digital;
  const errorsIndex = metrics.findIndex(metric => metric.label === "Errors");
  const metric = metrics[errorsIndex + 1];
  assert.equal(metric.label, SESSION_ERROR_RATE_LABEL);
  assert.equal(metric.metricKey, "dt.frontend.error.count");
  assert.equal(metric.displaySuffix, "/active session-min");

  const scoped = scopeDigitalMetrics([metric], "Example App").metrics[0];
  const from = '"2026-12-18T10:00:00Z"', to = '"2026-12-18T11:00:00Z"';
  const query = buildDqlHeatQuery(scoped, from, to, "5m");
  assert.match(query, /frontend\.name == "Example App"/);
  assert.match(query, /countDistinct\(dt\.frontend\.session\.active\.estimated_count/);
  assert.match(query, /if\(exposure\[\] > 0, errors\[\] \/ exposure\[\]/);
  const drill = buildDqlDrilldownQuery(scoped, from, to, "5m");
  assert.match(drill, /frontend\.name == "Example App"/);
  assert.match(drill, /exposure=sum\(samples\[active\]\)/);
  assert.match(drill, /by:\{displayName=frontend\.name\}/);
  assert.match(drill, /errors \/ exposure/);
  assert.equal(resolvePersonaHeatMetrics("digital", [metric]).find(item => item.label === SESSION_ERROR_RATE_LABEL).drilldownQuery, metric.drilldownQuery);
});

test("Error Rate session counts are scoped to displayed app names and the selected range", () => {
  const { buildErrorRateSessionCountQuery, parseErrorRateSessionCounts } = require("./queries.ts");
  const names = ['App "A"', "B", "B"];
  const digital = buildErrorRateSessionCountQuery(names, "start", "end", false);
  const mobile = buildErrorRateSessionCountQuery(names, "start", "end", true);
  for (const query of [digital, mobile]) {
    assert.match(query, /from:start, to:end/);
    assert.match(query, /dt\.rum\.user_type == "synthetic" OR isNull\(dt\.rum\.user_type\)/);
    assert.ok(query.includes(`in(frontend.name, ${JSON.stringify(names[0])}, "B")`));
    assert.match(query, /sessions=countDistinctExact\(dt\.rum\.session\.id\)/);
  }
  assert.match(digital, /"APPLICATION-"/);
  assert.match(mobile, /"MOBILE_APPLICATION-"/);
  assert.throws(() => buildErrorRateSessionCountQuery([], "a", "b", true), /application name/);
  assert.deepEqual([...parseErrorRateSessionCounts([{ displayName: "A", sessions: "12" }, { displayName: "B", sessions: 0 }])], [["A", 12], ["B", 0]]);
  for (const rows of [[{ displayName: "A", sessions: null }], [{ displayName: "A", sessions: -1 }], [{ displayName: "A", sessions: 1.5 }], [{ displayName: "A", sessions: 1 }, { displayName: "A", sessions: 2 }]]) {
    assert.throws(() => parseErrorRateSessionCounts(rows), /invalid or duplicate/);
  }
});

test("Mobile application scope enforces mobile type and filters expanded session app names", () => {
  const { buildConversionCohortComparisonQuery, buildConversionDrilldownQuery, buildConversionAnalysisQueries, buildDqlDetailQuery, buildDqlDrilldownQuery, buildDqlHeatQuery, scopeMobileMetrics } = require("./queries.ts");
  const sessions = {
    label: "Sessions", metricKey: "", aggregation: "sum", type: "dql",
    dqlQuery: `fetch user.sessions, from:\${from}, to:\${to}
| makeTimeseries value=count(), interval:\${interval}, time:start_time`,
  };
  const scopedSessions = scopeMobileMetrics([sessions], "Mobile App").metrics[0];
  const sessionHeat = buildDqlHeatQuery(scopedSessions, "a", "b", "5m");
  assert.match(sessionHeat, /\| filter dt\.rum\.application\.type == "mobile"\n\| expand frontend\.name\n\| filter frontend\.name == "Mobile App"\n\| makeTimeseries/);
  const allMobileSessions = buildDqlHeatQuery(scopeMobileMetrics([sessions], "").metrics[0], "a", "b", "5m");
  assert.match(allMobileSessions, /\| filter dt\.rum\.application\.type == "mobile"\n\| makeTimeseries/);
  assert.doesNotMatch(allMobileSessions, /expand frontend\.name|filter frontend\.name/);
  const breakdown = buildDqlDrilldownQuery({
    ...scopedSessions,
    dimensionConfig: { dimensions: "frontend.name" },
    dqlQuery: `fetch user.sessions, from:\${from}, to:\${to}
| filter dt.rum.application.type == "mobile"
| makeTimeseries value=count(), interval:\${interval}, time:start_time`,
  }, "a", "b", "5m");
  assert.match(breakdown, /\| expand frontend\.name\n\| filter frontend\.name == "Mobile App"/);

  const conversion = {
    label: "Conversion Rate", metricKey: "", aggregation: "avg", type: "dql", averageOrderValue: 125,
    dqlQuery: `fetch user.events, from:\${from}, to:\${to}
| filter dt.rum.user_type == "real_user"
| filter isNotNull(dt.rum.session.id)
| makeTimeseries sessions=countDistinctExact(dt.rum.session.id), converted=countDistinctExact(if(matchesPhrase(view.name, "/checkout/") or matchesPhrase(page.name, "/checkout/"), dt.rum.session.id)), interval:\${interval}
| fieldsAdd value=iCollectArray(if(sessions[] > 0, toDouble(coalesce(converted[], 0)) * 100.0 / toDouble(sessions[]), else:0.0))`,
  };
  const scopedConversion = scopeMobileMetrics([conversion], "Mobile App").metrics[0];
  const conversionHeat = buildDqlHeatQuery(scopedConversion, "a", "b", "5m");
  assert.match(conversionHeat, /\| filter dt\.rum\.application\.type == "mobile"\n\| filter frontend\.name == "Mobile App"\n\| filter dt\.rum\.user_type/);
  const comparison = buildConversionCohortComparisonQuery(scopedConversion, "geo.country.name", "US", "a", "b");
  assert.match(comparison, /\| filter dt\.rum\.application\.type == "mobile"\n\| filter frontend\.name == "Mobile App"/);
  const drilldown = buildConversionDrilldownQuery(scopedConversion, "geo.country.name", "a", "b", "5m");
  assert.match(drilldown, /\| filter dt\.rum\.application\.type == "mobile"\n\| filter frontend\.name == "Mobile App"/);
  const analysis = buildConversionAnalysisQueries(scopedConversion, "geo.country.name");
  const history = buildDqlDetailQuery(analysis.historyQuery, "US", '"a"', '"b"', "1h", scopedConversion);
  assert.match(history, /\| filter dt\.rum\.application\.type == "mobile"\n\| filter frontend\.name == "Mobile App"/);
  assert.equal(scopedConversion.averageOrderValue, 125);
  assert.deepEqual(scopeMobileMetrics([{ ...conversion, dqlQuery: "fetch bizevents\n| makeTimeseries value=count(), interval:${interval}" }], "Mobile App").unavailable, ["Conversion Rate"]);
  const webOnly = { ...sessions, dqlQuery: sessions.dqlQuery.replace("| makeTimeseries", '| filter dt.rum.application.type == "web"\n| makeTimeseries') };
  assert.deepEqual(scopeMobileMetrics([webOnly], "Mobile App").unavailable, ["Sessions"]);
});

test("conversion breakdown groups independent distinct sessions and fails closed on unsupported formulas", () => {
  const { buildConversionDrilldownQuery, scopeDigitalMetrics } = require("./queries.ts");
  const metric = {
    label: "Rate", metricKey: "", type: "dql", aggregation: "avg", appFilterField: "event.provider", appFilterValue: "example",
    dqlQuery: `fetch bizevents, from:\${from}, to:\${to}
| filter event.type == "cart" or event.type == "purchase"
| makeTimeseries carts = countDistinctExact(if(event.type == "cart", sessionId)), purchases = countDistinctExact(if(event.type == "purchase", sessionId)), interval:\${interval}
| fieldsAdd value = iCollectArray(if(carts[] > 0, toDouble(coalesce(purchases[], 0)) / toDouble(carts[]) * 100.0, else: 0.0))`,
  };
  const scoped = scopeDigitalMetrics([metric], "Example").metrics[0];
  const query = buildConversionDrilldownQuery(scoped, "geo.country, browser.name", "a", "b", "5m");
  assert.match(query, /\| filter event\.provider == "example"/);
  assert.match(query, /carts=countDistinctExact\(if\(event\.type == "cart", sessionId\)\)/);
  assert.match(query, /purchases=countDistinctExact\(if\(event\.type == "purchase", sessionId\)\)/);
  assert.match(query, /by:\{geo\.country, browser\.name\}/);
  assert.match(query, /if\(carts > 0, toDouble\(coalesce\(purchases, 0\)\) \/ toDouble\(carts\) \* 100\.0, else:0\.0\)/);
  assert.match(query, /\| fields displayName=.*value, numerator=purchases, denominator=carts/);
  assert.match(query, /\| sort value asc/);
  assert.throws(() => buildConversionDrilldownQuery(metric, "country | fetch logs", "a", "b", "5m"), /field names/);
  assert.throws(() => buildConversionDrilldownQuery(metric, "", "a", "b", "5m"), /at least one/);
  assert.equal(buildConversionDrilldownQuery({ ...metric, dqlQuery: metric.dqlQuery.replace("* 100.0", "* 50.0") }, "country", "a", "b", "5m"), undefined);
  assert.equal(buildConversionDrilldownQuery({ ...metric, dqlQuery: metric.dqlQuery.replace('sessionId)), interval:', 'otherId)), interval:') }, "country", "a", "b", "5m"), undefined);
});

test("RUM conversion is app-scoped automatically and supports a session breakdown", () => {
  const { buildConversionAnalysisQueries, buildConversionDrilldownQuery, buildDqlDetailQuery, buildDqlHeatQuery, parseDqlHeatResult, scopeDigitalMetrics } = require("./queries.ts");
  const metric = {
    label: "Conversion Rate", metricKey: "", type: "dql", aggregation: "avg",
    appFilterValue: "dynatrace.experience.vitals",
    dqlQuery: `fetch user.events, from:\${from}, to:\${to}
| filter frontend.name == "Astroshop"
| filter dt.rum.user_type == "real_user"
| filter characteristics.has_navigation or characteristics.has_view_summary or characteristics.has_page_summary
| filter isNotNull(dt.rum.session.id)
| makeTimeseries sessions = countDistinctExact(dt.rum.session.id),
    converted = countDistinctExact(if(matchesPhrase(view.name, "/cart/checkout/") or matchesPhrase(page.name, "/cart/checkout/"), dt.rum.session.id)),
    interval:\${interval}
| fieldsAdd value = iCollectArray(if(sessions[] > 0, toDouble(coalesce(converted[], 0)) * 100.0 / toDouble(sessions[]), else: 0.0))`,
  };
  const scoped = scopeDigitalMetrics([metric], "Astroshop");
  assert.deepEqual(scoped.unavailable, []);
  const heatQuery = buildDqlHeatQuery(scoped.metrics[0], "a", "b", "5m");
  assert.match(heatQuery, /\| filter frontend\.name == "Astroshop"/);
  assert.doesNotMatch(heatQuery, /dynatrace\.experience\.vitals/);
  assert.equal((heatQuery.match(/\| filter frontend\.name == "Astroshop"/g) ?? []).length, 1);
  const breakdown = buildConversionDrilldownQuery(scoped.metrics[0], "geo.country.name, browser.name", "a", "b", "5m");
  assert.match(breakdown, /\| filter frontend\.name == "Astroshop"/);
  assert.match(breakdown, /sessions=countDistinctExact\(dt\.rum\.session\.id\)/);
  assert.match(breakdown, /matchesPhrase\(view\.name, "\/cart\/checkout\/"\) or matchesPhrase\(page\.name, "\/cart\/checkout\/"\)/);
  assert.match(breakdown, /by:\{geo\.country\.name, browser\.name\}/);
  assert.match(breakdown, /fields displayName=.*value, numerator=converted, denominator=sessions/);
  const analysis = buildConversionAnalysisQueries(scoped.metrics[0], "geo.country.name");
  assert.ok(analysis);
  assert.match(analysis.historyQuery, /conversionDisplayName=coalesce\(toString\(geo\.country\.name\), "Unknown"\)/);
  assert.match(analysis.historyQuery, /conversionDisplayName == \$\{row\}/);
  assert.match(analysis.historyQuery, /makeTimeseries sessions=countDistinctExact\(dt\.rum\.session\.id\), converted=countDistinctExact/);
  assert.match(analysis.historyQuery, /fieldsAdd value=iCollectArray\(if\(sessions\[\] > 0/);
  assert.match(analysis.dimensionQuery, /by:\{country=geo\.country\.iso_code, os=os\.name\}/);
  assert.match(analysis.dimensionQuery, /denominator=countDistinctExact/);
  assert.match(analysis.dimensionQuery, /numerator=countDistinctExact/);
  assert.doesNotMatch(analysis.dimensionQuery, /\| fields country=/);
  const historyQuery = buildDqlDetailQuery(analysis.historyQuery, "US", '"2026-01-01T00:00:00Z"', '"2026-01-02T00:00:00Z"', "1h", scoped.metrics[0]);
  assert.match(historyQuery, /conversionDisplayName == "US"/);
  assert.match(historyQuery, /frontend\.name == "Astroshop"/);
  const dimensionQuery = buildDqlDetailQuery(analysis.dimensionQuery, "US", '"2026-01-01T00:00:00Z"', '"2026-01-02T00:00:00Z"', undefined, scoped.metrics[0]);
  assert.match(dimensionQuery, /conversionDisplayName == "US"/);
  assert.match(dimensionQuery, /by:\{country=geo\.country\.iso_code, os=os\.name\}/);
  assert.equal(parseDqlHeatResult([{ value: [100, 100] }], scoped.metrics[0]).fmt(100), "100.00%");
  const conversionValues = parseDqlHeatResult(
    [{ value: [95.1, 97.05] }],
    { ...scoped.metrics[0], displayUnit: "ns->ms", displaySuffix: undefined },
  );
  assert.deepEqual(conversionValues.timeline, [95.1, 97.05]);
  assert.equal(conversionValues.fmt(conversionValues.timeline[0]), "95.10%");
  assert.equal(buildConversionDrilldownQuery({ ...metric, dqlQuery: metric.dqlQuery.replace("* 100.0", "* 50.0") }, "browser.name", "a", "b", "5m"), undefined);
  assert.deepEqual(scopeDigitalMetrics([{ ...metric, appFilterField: "bad | filter true" }], "Astroshop").unavailable, ["Conversion Rate"]);
});

test("health and timeline queries omit automatic intervals while preserving explicit intervals", () => {
  const { serviceHealthQuery, databaseQuery, deploymentTimelineQuery, platformTimelineQuery, logErrorsQuery, hostHealthQuery, networkErrorsQuery } = require("./queries.ts");
  for (const build of [serviceHealthQuery, databaseQuery, deploymentTimelineQuery, platformTimelineQuery]) {
    assert.doesNotMatch(build("now()-2h", "now()"), /interval:/);
    assert.doesNotMatch(build("now()-2h", "now()", "auto"), /interval:/);
    assert.match(build("now()-2h", "now()", "5m"), /interval:5m\b/);
  }
  for (const build of [logErrorsQuery, hostHealthQuery, networkErrorsQuery]) {
    assert.doesNotMatch(build("now()-2h", "now()"), /interval:auto/);
  }
});

test("service error rate is calculated after request and error totals", () => {
  const { serviceHealthQuery } = require("./queries.ts");
  const query = serviceHealthQuery("now()-2h", "now()", "5m");
  assert.match(query, /totalErrors=arraySum\(err\),\s*totalRequests=arraySum\(total\),\s*avgRtMs=arrayAvg\(rt\)\/1000000\s*\| fieldsAdd errorRatePct=if\(totalRequests>0, toDouble\(totalErrors\)\/toDouble\(totalRequests\)\*100, else:0\.0\)/);
});

test("service breakdown accepts the saved entityName dimension and returns the raw entity ID", () => {
  const query = buildEntityBreakdownQuery("dt.service.request.response_time", "dt.entity.service", "now()-2h", "now()", 0.000001, "entityName(dt.entity.service)");
  assert.match(query, /by:\{dt\.smartscape\.service\}/);
  assert.match(query, /entityId=toString\(dt\.smartscape\.service\), dimensionValue=toString\(dt\.smartscape\.service\), displayName=coalesce\(getNodeName\(dt\.smartscape\.service\)/);
  assert.doesNotMatch(query, /entityName\(/);
  assert.match(query, /avg=val \* 0\.000001/);
});

test("service breakdown groups each configured field independently and uses total requests for error rates", () => {
  const dimensions = followTheRedDimensions("entityName(dt.entity.service), endpoint.name", ["dt.entity.service"]);
  assert.deepEqual(dimensions, ["dt.smartscape.service", "endpoint.name"]);
  const queries = dimensions.map(field => buildEntityBreakdownQuery("dt.service.request.failure_rate", "dt.entity.service", "now()-2h", "now()", 1, field));
  assert.match(queries[0], /by:\{dt\.smartscape\.service\}/);
  assert.match(queries[1], /by:\{endpoint\.name\}/);
  assert.match(queries[1], /entityId="", dimensionValue=toString\(endpoint\.name\)/);
  const query = queries[0];
  assert.match(query, /requests=sum\(dt\.service\.request\.count, scalar:true\)/);
  assert.match(query, /if\(requests > 0, failures \* 100\.0 \/ requests\)/);
  assert.throws(() => buildEntityBreakdownQuery("dt.service.request.count", "dt.entity.service", "now()-2h", "now()", 1, "dt.entity.service, endpoint.name"), /one dimension/);
  assert.throws(() => buildEntityBreakdownQuery("dt.service.request.count", "dt.entity.service", "now()-2h", "now()", 1, "entityName(dt.entity.service).handler"), /must be metric field names/);
});

test("legacy saved dimensions map to supported Smartscape fields without inventing custom-device identities", () => {
  assert.deepEqual(
    followTheRedDimensions("entityName(dt.entity.host), dt.entity.service, entityName(dt.entity.process_group_instance), dt.entity.cloud_application_namespace, entityName(dt.entity.custom_device)", []),
    ["dt.smartscape.host", "dt.smartscape.service", "dt.smartscape.process", "dt.smartscape.k8s_namespace", "dt.entity.custom_device"],
  );
  const query = buildEntityBreakdownQuery("dt.network.example", "dt.entity.custom_device", "a", "b", 1, "entityName(dt.entity.custom_device)");
  assert.match(query, /displayName=toString\(dt\.entity\.custom_device\)/);
  assert.doesNotMatch(query, /entityName\(|getNodeName\(/);
});

test("saved built-in span metrics inherit Smartscape queries while custom DQL remains unchanged", () => {
  const { resolvePersonaHeatMetrics } = require("./constants.ts");
  const defaults = resolvePersonaHeatMetrics("developer");
  const spanMetrics = defaults.filter(metric => ["Chatty APIs", "Circular Deps", "Slow Consumers"].includes(metric.label));
  assert.equal(spanMetrics.length, 3);
  const saved = spanMetrics.map(metric => ({ ...metric, dqlQuery: "fetch spans | fields entityName(dt.entity.service)" }));
  const custom = { label: "Custom", metricKey: "", aggregation: "avg", type: "dql", dqlQuery: "fetch logs | fields entityName(dt.entity.host)" };
  const resolved = resolvePersonaHeatMetrics("developer", [...saved, custom]);
  for (const metric of resolved.filter(metric => spanMetrics.some(item => item.label === metric.label))) {
    assert.match(metric.dqlQuery, /getNodeName\(dt\.smartscape\.service\)/);
    assert.doesNotMatch(metric.dqlQuery, /entityName\(/);
  }
  assert.equal(resolved.find(metric => metric.label === "Custom").dqlQuery, custom.dqlQuery);
});

test("DBA and Network defaults provide scoped FTR queries and preserve saved overrides", () => {
  const { resolvePersonaHeatMetrics } = require("./constants.ts");
  const { buildDqlDrilldownQuery } = require("./queries.ts");
  const dba = resolvePersonaHeatMetrics("dba");
  const network = resolvePersonaHeatMetrics("network");
  assert.equal(dba.length, 6);
  assert.equal(network.length, 5);
  for (const metric of [...dba, ...network]) {
    const query = buildDqlDrilldownQuery(metric, "now()-2h", "now()", "5m");
    assert.ok(query, metric.label);
    assert.match(query, /from:now\(\)-2h/);
    assert.match(query, /to:now\(\)/);
    assert.match(query, /displayName/);
    assert.match(query, /value/);
    assert.doesNotMatch(query, /\$\{/);
    assert.doesNotMatch(query, /entityName\(/);
    if (network.includes(metric)) {
      assert.ok(query.includes(`sum(${metric.metricKey}, scalar:true)`));
      assert.match(query, /by:\{dt\.smartscape\.host\}/);
      assert.match(query, /getNodeName\(dt\.smartscape\.host\)/);
    } else {
      assert.match(query, /by:\{db\.system, db\.namespace\}/);
    }
  }
  assert.match(dba.find(metric => metric.label === "N+1 Queries").drilldownQuery, /aggregation\.count > 1/);
  for (const persona of ["dba", "network"]) {
    const [first, second, third] = resolvePersonaHeatMetrics(persona);
    const { drilldownQuery, ...legacy } = first;
    const customQuery = "fetch spans | summarize displayName=\"custom\", value=count()";
    const resolved = resolvePersonaHeatMetrics(persona, [legacy, { ...second, drilldownQuery: customQuery }, { ...third, drilldownQuery: "" }]);
    assert.equal(resolved[0].drilldownQuery, drilldownQuery);
    assert.equal(resolved[1].drilldownQuery, customQuery);
    assert.equal(resolved[2].drilldownQuery, "");
    if (persona === "network") {
      const oldQuery = first.drilldownQuery.replace(", entityId=toString(dt.smartscape.host), value", ", value");
      assert.equal(resolvePersonaHeatMetrics(persona, [{ ...first, drilldownQuery: oldQuery }])[0].drilldownQuery, first.drilldownQuery);
    }
  }
});

test("DBA and Network row details use the same selected label and preserve customized queries", () => {
  const { resolvePersonaHeatMetrics } = require("./constants.ts");
  const { buildDqlDetailQuery, aggregateDqlDimensions } = require("./queries.ts");
  const row = 'name / "quoted"\\value';
  for (const persona of ["dba", "network"]) {
    const defaults = resolvePersonaHeatMetrics(persona);
    for (const metric of defaults) {
      const history = buildDqlDetailQuery(metric.drilldownHistoryQuery, row, '"2026-01-01T00:00:00Z"', '"2026-01-02T00:00:00Z"', "1h", metric);
      const dimensions = buildDqlDetailQuery(metric.drilldownDimensionQuery, row, '"2026-01-01T00:00:00Z"', '"2026-01-02T00:00:00Z"', undefined, metric);
      assert.ok(metric.dimensionConfig?.dimensions, metric.label);
      assert.ok(history.includes(`== ${JSON.stringify(row)}`), metric.label);
      assert.ok(dimensions.includes(`== ${JSON.stringify(row)}`), metric.label);
      assert.match(history, /interval:1h/);
      assert.match(history, /\| fieldsAdd value=(?:toDouble\(value\[\]\)|repeated\[\] - toDouble\(groups\[\]\))/);
      assert.match(dimensions, /country/);
      assert.match(dimensions, /os/);
      assert.match(dimensions, /value/);
      assert.doesNotMatch(history + dimensions, /\$\{|entityName\(/);
      if (persona === "network") {
        assert.ok(history.includes(`sum(${metric.metricKey})`));
        assert.ok(dimensions.includes(`sum(${metric.metricKey}, scalar:true)`));
        assert.match(dimensions, /dt\.smartscape\.process/);
      } else {
        assert.match(history, /db\.namespace/);
        assert.match(dimensions, /db\.operation\.name/);
        assert.equal(metric.drilldownDimensionDisplayUnit, "count");
      }
    }
    const [first, second, third] = defaults;
    const { drilldownHistoryQuery, drilldownDimensionQuery, dimensionConfig, drilldownDimensionFirstLabel, drilldownDimensionSecondLabel, drilldownDimensionDisplayUnit, ...legacy } = first;
    const customRows = { ...second, drilldownQuery: "custom row query", drilldownHistoryQuery: undefined, drilldownDimensionQuery: undefined, dimensionConfig: undefined };
    const customDetails = { ...third, drilldownHistoryQuery: "custom history", drilldownDimensionQuery: "custom dimensions", drilldownDimensionDisplayUnit: "raw" };
    const resolved = resolvePersonaHeatMetrics(persona, [legacy, customRows, customDetails]);
    assert.equal(resolved[0].drilldownHistoryQuery, drilldownHistoryQuery);
    assert.equal(resolved[0].drilldownDimensionQuery, drilldownDimensionQuery);
    assert.deepEqual(resolved[0].dimensionConfig, dimensionConfig);
    assert.equal(resolved[0].drilldownDimensionFirstLabel, drilldownDimensionFirstLabel);
    assert.equal(resolved[0].drilldownDimensionSecondLabel, drilldownDimensionSecondLabel);
    assert.equal(resolved[0].drilldownDimensionDisplayUnit, drilldownDimensionDisplayUnit);
    assert.equal(resolved[1].drilldownHistoryQuery, undefined);
    assert.equal(resolved[1].drilldownDimensionQuery, undefined);
    assert.equal(resolved[1].dimensionConfig, undefined);
    assert.equal(resolved[2].drilldownHistoryQuery, "custom history");
    assert.equal(resolved[2].drilldownDimensionQuery, "custom dimensions");
    assert.equal(resolved[2].drilldownDimensionDisplayUnit, "raw");
  }
  assert.deepEqual(aggregateDqlDimensions([{ country: "SELECT", os: "Checkout", value: 2 }, { country: "SELECT", os: "Other", value: 3 }], "country"), [{ name: "SELECT", value: 5 }]);
});

test("frontend app and page breakdowns resolve a root entity only from a unique frontend", () => {
  const app = buildFrontendBreakdownQuery("dt.frontend.user_action.duration", "Duration", "frontend.name", "a", "b");
  const page = buildFrontendBreakdownQuery("dt.frontend.user_action.duration", "Duration", "page.name", "a", "b");
  assert.match(app, /by:\{displayName=toString\(frontend\.name\)\}/);
  assert.match(app, /frontendCount == 1 and missingFrontend == 0/);
  assert.doesNotMatch(app, /isNotNull\(page\.name\)|sub=|displayName=page\.name/);
  assert.match(page, /by:\{displayName=toString\(arrayElement\(splitString/);
  assert.match(page, /frontendEntityId=takeAny\(toString\(dt\.smartscape\.frontend\)\)/);
  assert.match(page, /frontendCount=countDistinctExact\(dt\.smartscape\.frontend\)/);
  assert.match(page, /entityId=if\(frontendCount == 1 and missingFrontend == 0/);
  assert.match(page, /entityName=if\(frontendCount == 1 and missingFrontend == 0, coalesce\(frontendName, displayName\)/);
  assert.doesNotMatch(page, /by:\{displayName=frontend\.name|isNotNull\(frontend\.name\)/);
  const name = '/page"\\test';
  const history = buildFrontendHistoryQuery("dt.frontend.user_action.duration", "Duration", "page.name", name, "a", "b", "5m");
  assert.ok(history.includes(`== ${JSON.stringify(name)}`));
  assert.match(history, /isNotNull\(page\.name\)/);
  assert.doesNotMatch(history, /frontend\.name ==/);
  assert.match(history, /value\[\] \/ 10000000/);
  const rate = buildFrontendHistoryQuery("dt.rum.error.count", "Error Rate", "frontend.name", "My app", "a", "b", "5m");
  assert.match(rate, /errors\[\] \* 100\.0 \/ sessions\[\]/);
  assert.throws(() => buildFrontendBreakdownQuery("x", "x", "frontend.name, page.name", "a", "b"), /one validated dimension/);
  assert.throws(() => buildFrontendHistoryQuery("dt.frontend.unknown", "Unknown", "frontend.name", "App", "a", "b", "5m"), /not supported/);
});

test("metric dimension charts scope and aggregate the configured field within the selected row", () => {
  const metric = { label: "CPU", metricKey: "dt.host.cpu.usage", aggregation: "avg", displayUnit: "pct" };
  const query = buildMetricDimensionQuery(metric, "dt.entity.host", 'HOST-"one', "host.os", "now()-2h", "now()", 1);
  assert.match(query, /timeseries value=avg\(dt\.host\.cpu\.usage, scalar:true\)/);
  assert.match(query, /by:\{dt\.smartscape\.host, host\.os\}/);
  assert.ok(query.includes(`toString(dt.smartscape.host) == ${JSON.stringify('HOST-"one')}`));
  assert.match(query, /fields name=toString\(host\.os\), value/);
  const same = buildMetricDimensionQuery(metric, "host.os", "Linux", "host.os", "a", "b", 1);
  assert.match(same, /by:\{host\.os\}/);
  const sum = { label: "Count", metricKey: "custom.event-count", aggregation: "sum" };
  assert.match(buildMetricDimensionQuery(sum, "host.os", "Linux", "region", "a", "b", 1), /sum\(`custom\.event-count`, scalar:true\)/);
  assert.throws(() => buildMetricDimensionQuery(metric, "dt.entity.host", "x", "host.os | limit 1", "a", "b", 1), /field names/);
  assert.throws(() => buildMetricDimensionQuery({ ...sum, metricKey: "bad) | fetch logs" }, "host.os", "Linux", "region", "a", "b", 1), /metric key/);
});

test("ratio chart uses metric numerator and denominator and rejects invalid data", () => {
  const metric = { label: "Rate", metricKey: "dt.service.request.failure_count", denominatorKey: "dt.service.request.count", aggregation: "sum", type: "ratio" };
  const query = buildMetricDimensionQuery(metric, "dt.entity.service", "SERVICE-A", "endpoint.name", "a", "b", 1);
  assert.match(query, /numerator=sum\(dt\.service\.request\.failure_count, scalar:true\), denominator=sum\(dt\.service\.request\.count, scalar:true\)/);
  assert.match(query, /if\(denominator > 0, numerator \* 100\.0 \/ denominator\)/);
  assert.throws(() => buildMetricDimensionQuery({ ...metric, denominatorKey: undefined }, "dt.entity.service", "x", "endpoint.name", "a", "b", 1), /denominator/);
  assert.deepEqual(parseMetricDimensionRecords([{ name: "One", value: -2 }], false), [{ name: "One", value: -2 }]);
  assert.throws(() => parseMetricDimensionRecords([{ name: "One", value: -2 }], true), /Negative/);
  assert.throws(() => parseMetricDimensionRecords([{ name: "One", value: null }], false), /invalid/);
  assert.deepEqual(parseMetricDimensionRecords([{ name: "One", value: "12" }], true), [{ name: "One", value: 12 }]);
});

test("frontend dimensions accept Grail long strings and reject invalid counts and values", () => {
  assert.deepEqual(parseFrontendDimensionRecords([{ name: "US", count: "1944", avgVal: 20.8 }], "ms"), [{ name: "US", value: 1944, avg: 20.8, unit: "ms" }]);
  for (const count of [null, "", "garbage", "-1", "1.5", "9007199254740992"]) {
    assert.throws(() => parseFrontendDimensionRecords([{ name: "US", count }]), /Invalid/);
  }
  assert.throws(() => parseFrontendDimensionRecords([{ name: "US", count: "1", avgVal: "NaN" }]), /Invalid/);
});

test("frontend chart defaults populate existing metrics while preserving user choices", () => {
  const { resolvePersonaHeatMetrics } = require("./constants.ts");
  const defaults = resolvePersonaHeatMetrics("digital");
  const nativeMetrics = defaults.filter(metric => metric.type !== "dql" && !metric.dqlQuery?.trim());
  assert.ok(nativeMetrics.every(metric => metric.drilldownDimensionFirstField === "geo.country.iso_code" && metric.drilldownDimensionSecondField === "browser.name"));
  const [original] = nativeMetrics;
  const saved = { ...original, drilldownDimensionFirstField: "geo.city.name", drilldownDimensionFirstLabel: "City", drilldownDimensionSecondField: "", drilldownDimensionSecondLabel: "" };
  const [custom] = resolvePersonaHeatMetrics("digital", [saved]);
  assert.equal(custom.drilldownDimensionFirstField, "geo.city.name");
  assert.equal(custom.drilldownDimensionFirstLabel, "City");
  assert.equal(custom.drilldownDimensionSecondField, "");
  assert.equal(custom.drilldownDimensionSecondLabel, "");
  const [legacy] = resolvePersonaHeatMetrics("digital", [{ ...original, drilldownDimensionFirstField: undefined, drilldownDimensionFirstLabel: undefined }]);
  assert.equal(legacy.drilldownDimensionFirstField, "geo.country.iso_code");
  assert.equal(legacy.drilldownDimensionFirstLabel, "Country");
});

test("known service and host metrics receive their chart defaults without altering custom DQL", () => {
  const { resolvePersonaHeatMetrics } = require("./constants.ts");
  const service = resolvePersonaHeatMetrics("developer").filter(metric => metric.metricKey.startsWith("dt.service.request."));
  assert.ok(service.every(metric => metric.drilldownDimensionFirstField === "endpoint.name" && metric.drilldownDimensionSecondField === "http.request.method"));
  const hosts = resolvePersonaHeatMetrics("platform").filter(metric => metric.type !== "dql" && metric.metricKey.startsWith("dt.host."));
  assert.ok(hosts.every(metric => metric.drilldownDimensionFirstField === "host.name" && metric.drilldownDimensionSecondField === "dt.host_group.id"));
  const customDql = resolvePersonaHeatMetrics("devops").find(metric => metric.type === "dql" && metric.metricKey === "dt.host.cpu.usage");
  assert.equal(customDql.drilldownDimensionFirstField, undefined);
  const [custom] = resolvePersonaHeatMetrics("developer", [{ ...service[0], drilldownDimensionFirstField: "http.response.status_code", drilldownDimensionFirstLabel: "Status" }]);
  assert.equal(custom.drilldownDimensionFirstField, "http.response.status_code");
  assert.equal(custom.drilldownDimensionFirstLabel, "Status");
});

test("anomaly review uses prior buckets only and does not score a flat baseline", () => {
  const history = summarizeDrillHistory([9, 10, 11, 10, 20]);
  assert.equal(history.mean, 10);
  assert.equal(history.sampleSize, 4);
  assert.equal(history.median, 10);
  assert.equal(history.peak, 4);
  assert.equal(history.flagged, true);
  assert.equal(summarizeDrillHistory([10, 10, 12]).score, null);
});

const sessionMetric = {
  label: "Sessions",
  metricKey: "",
  aggregation: "avg",
  type: "dql",
  dimensionConfig: { dimensions: "frontend.name" },
  dqlQuery: `fetch user.sessions, from:\${from}, to:\${to}
| filter dt.rum.application.type == "mobile"
| makeTimeseries value=count(), interval:\${interval}, time:start_time`,
};
const errorMetric = {
  label: "Errors",
  metricKey: "",
  aggregation: "sum",
  type: "dql",
  dqlQuery: `timeseries value = sum(dt.frontend.error.count),
  filter: frontend.name == "L1168_mobile",
  from: \${from},
  to: \${to},
  interval: \${interval}`,
  drilldownQuery: `timeseries value = sum(dt.frontend.error.count, scalar: true),
  by: {frontend.name, error.type},
  filter: frontend.name == "L1168_mobile",
  from: \${from},
  to: \${to}
| fields displayName = concat(frontend.name, " / ", coalesce(error.type, "Unknown")), value
| sort value desc`,
};

test("builds the mobile session breakdown for the configured timeframe", () => {
  const query = buildDqlDrilldownQuery(sessionMetric, "now()-2h", "now()", "5m");
  assert.match(query, /fetch user\.sessions, from:now\(\)-2h, to:now\(\)/);
  assert.match(query, /\| expand frontend\.name/);
  assert.match(query, /summarize value=count\(\), by:\{displayName=frontend\.name\}/);
});

test("does not infer a breakdown for other dimensions or modified queries", () => {
  assert.equal(buildDqlDrilldownQuery({ ...sessionMetric, dimensionConfig: { dimensions: "os.name" } }, "a", "b", "5m"), undefined);
  assert.equal(buildDqlDrilldownQuery({ ...sessionMetric, dqlQuery: sessionMetric.dqlQuery.replace("| makeTimeseries", '| filter os.name == "iOS"\n| makeTimeseries') }, "a", "b", "5m"), undefined);
  assert.equal(buildDqlDrilldownQuery({ ...sessionMetric, dqlQuery: sessionMetric.dqlQuery.replace('"mobile"', '"MOBILE"') }, "a", "b", "5m"), undefined);
});

test("validates and sorts custom drill-down results", () => {
  assert.deepEqual(parseDqlDrilldownRecords([{ displayName: "B", value: 2 }, { displayName: "A", value: "10" }]), [
    { displayName: "A", value: 10 },
    { displayName: "B", value: 2 },
  ]);
  assert.deepEqual(parseDqlDrilldownRecords([]), []);
  assert.equal(parseDqlDrilldownRecords([{ displayName: "A", value: null }]), null);
  assert.equal(parseDqlDrilldownRecords([{ value: 1 }]), null);
});

test("uses a custom drill-down query and substitutes the timeframe and interval", () => {
  const metric = {
    ...sessionMetric,
    drilldownQuery: "fetch logs\n| makeTimeseries value=count(), interval:${interval}\n| fields displayName, value",
  };
  assert.equal(
    buildDqlDrilldownQuery(metric, "now()-2h", "now()", "5m"),
    "fetch logs, from:now()-2h, to:now()\n| makeTimeseries value=count(), interval:5m\n| fields displayName, value",
  );
  assert.equal(isMobileSessionDrilldown(metric), false);
});

test("enables session pills only for the recognized automatic breakdown", () => {
  assert.equal(isMobileSessionDrilldown(sessionMetric), true);
  assert.equal(isMobileSessionDrilldown({ ...sessionMetric, dqlQuery: sessionMetric.dqlQuery.replace('"mobile"', '"web"') }), false);
  assert.equal(isMobileSessionDrilldown({ ...sessionMetric, dimensionConfig: { dimensions: "os.name" } }), false);
});

test("anchors complete hourly history to the selected end and avoids recent session delay", () => {
  const now = Date.parse("2026-03-20T12:40:00Z");
  assert.deepEqual(mobileSessionHistoryWindow("now()", now), {
    from: '"2026-03-13T10:00:00.000Z"', to: '"2026-03-20T10:00:00.000Z"', startMs: Date.parse("2026-03-13T10:00:00Z"),
  });
  assert.equal(mobileSessionHistoryWindow('"2026-03-15T08:35:00Z"', now).to, '"2026-03-15T08:00:00.000Z"');
  assert.equal(mobileSessionHistoryWindow("now()-1d", now).to, '"2026-03-19T12:00:00.000Z"');
  assert.throws(() => mobileSessionHistoryWindow("invalid", now), /timeframe end/);
});

test("escapes frontend names and uses mobile session dimensions and hourly counts", () => {
  const name = 'app"\\name\nnext';
  for (const kind of ["history", "dimension", "impact"]) {
    const query = buildMobileSessionDetailQuery(name, "now()-2h", "now()", kind);
    assert.ok(query.includes(`| filter frontend.name == ${JSON.stringify(name)}`));
    assert.match(query, /\| expand frontend\.name/);
  }
  assert.match(buildMobileSessionDetailQuery(name, "a", "b", "history"), /makeTimeseries value=count\(default:0\), interval:1h, time:start_time/);
  assert.match(buildMobileSessionDetailQuery(name, "a", "b", "dimension"), /country=geo\.country\.name, os=os\.name/);
});

test("rejects incomplete or invalid history instead of inventing data", () => {
  assert.deepEqual(parseMobileSessionHistory([{ value: [0, "4", 2] }]), [0, 4, 2]);
  assert.equal(parseMobileSessionHistory([]), null);
  assert.equal(parseMobileSessionHistory([{ value: [1, null] }]), null);
  assert.equal(parseMobileSessionHistory([{ value: [1, -1] }]), null);
  const start = Date.parse("2026-03-13T10:00:00Z");
  const record = { value: Array(168).fill(1), timeframe: { start: "2026-03-13T10:00:00Z", end: "2026-03-20T10:00:00Z" } };
  assert.equal(parseMobileSessionHistory([record], start).length, 168);
  assert.equal(parseMobileSessionHistory([{ ...record, timeframe: { ...record.timeframe, start: "2026-03-13T11:00:00Z" } }], start), null);
  assert.equal(parseMobileSessionHistory([{ ...record, value: Array(167).fill(1) }], start), null);
});

test("enables error pills only for the supported matched metric and breakdown", () => {
  assert.equal(getMobileErrorDrilldownFrontend(errorMetric), "L1168_mobile");
  assert.equal(getMobileErrorDrilldownFrontend({ ...errorMetric, drilldownQuery: errorMetric.drilldownQuery.replace("L1168_mobile", "other") }), undefined);
  assert.equal(getMobileErrorDrilldownFrontend({ ...errorMetric, dqlQuery: errorMetric.dqlQuery.replace("interval:", 'filter: error.type == "crash", interval:') }), undefined);
  const escaped = JSON.stringify('app"\\ name');
  assert.equal(getMobileErrorDrilldownFrontend({
    ...errorMetric,
    dqlQuery: errorMetric.dqlQuery.replace('"L1168_mobile"', escaped),
    drilldownQuery: errorMetric.drilldownQuery.replace('"L1168_mobile"', escaped),
  }), 'app"\\ name');
  const query = buildDqlDrilldownQuery(errorMetric, "now()-2h", "now()", "5m");
  assert.match(query, /\| fields displayName=.*value, frontend\.name, error\.type/);
  assert.deepEqual(parseDqlDrilldownRecords([{ displayName: "L1168_mobile / crash", value: 4, "frontend.name": "L1168_mobile", "error.type": "crash" }]), [
    { displayName: "L1168_mobile / crash", value: 4, frontend: "L1168_mobile", errorType: "crash" },
  ]);
  assert.deepEqual(parseDqlDrilldownRecords([{ displayName: "L1168_mobile / Unknown", value: 1, "frontend.name": "L1168_mobile", "error.type": null }]), [
    { displayName: "L1168_mobile / Unknown", value: 1, frontend: "L1168_mobile", errorType: null },
  ]);
});

test("scopes error history and event breakdowns to the selected frontend and type", () => {
  const frontend = 'app"\\x';
  const type = 'crash"\\x';
  for (const kind of ["history", "dimension", "impact"]) {
    const query = buildMobileErrorDetailQuery(frontend, type, "a", "b", kind);
    assert.ok(query.includes(`frontend.name == ${JSON.stringify(frontend)} and error.type == ${JSON.stringify(type)}`));
  }
  assert.match(buildMobileErrorDetailQuery(frontend, null, "a", "b", "history"), /isNull\(error\.type\)/);
  assert.match(buildMobileErrorDetailQuery(frontend, type, "a", "b", "impact"), /countDistinct\(dt\.rum\.session\.id\)/);
});

test("custom detail queries safely substitute row and require time controls", () => {
  const template = 'filter name == ${row} | timeseries from:${from}, to:${to}, interval:${interval}';
  const row = 'app"\\name\n';
  assert.equal(buildDqlDetailQuery(template, row, '"a"', '"b"', "15m"), `filter name == ${JSON.stringify(row)} | timeseries from:"a", to:"b", interval:15m`);
  assert.throws(() => buildDqlDetailQuery("filter name == ${row}", row, "a", "b", "1h"), /from/);
  assert.throws(() => buildDqlDetailQuery("${row} ${from} ${to} ${interval}", row, "a", "b"), /interval/);
});

test("history requires complete aligned numeric data", () => {
  const start = Date.parse("2026-03-20T10:00:00Z");
  const end = start + 2 * 3600000;
  const record = { value: [0, 3], timeframe: { start: "2026-03-20T10:00:00Z", end: "2026-03-20T12:00:00Z" } };
  assert.deepEqual(parseDqlHistory([record], start, end, 3600000), [0, 3]);
  assert.throws(() => parseDqlHistory([{ ...record, value: [1, null] }], start, end, 3600000), /missing/);
  assert.throws(() => parseDqlHistory([{ ...record, value: [1, -1] }], start, end, 3600000), /negative/);
  assert.throws(() => parseDqlHistory([record], start - 3600000, end, 3600000), /timeframe/);
  assert.throws(() => parseDqlHistory([], start, end, 3600000), /timeframe/);
  assert.equal(resolveDqlTimeframeEnd("now()-1d", end), end - 86400000);
  assert.throws(() => resolveDqlTimeframeEnd("bad", end), /timeframe end/);
});

test("history parsers accept SDK-converted timeframe dates from execute and poll", async () => {
  const start = Date.parse("2026-11-11T20:00:00Z");
  const end = start + 7 * 86400000;
  const values = Array.from({ length: 168 }, (_, i) => i);
  const client = new QueryExecutionClient({
    send: async () => ({
      status: 200,
      body: async () => ({
        state: "SUCCEEDED",
        result: {
          records: [{ value: [...values], timeframe: { start: "2026-11-11T20:00:00.000000000Z", end: "2026-11-18T20:00:00.000000000Z" } }],
          types: [],
          metadata: {},
        },
      }),
    }),
  });
  for (const response of [
    await client.queryExecute({ body: { query: "data record()" } }),
    await client.queryPoll({ requestToken: "test-token" }),
  ]) {
    const records = response.result.records;
    assert.ok(records[0].timeframe.start instanceof Date);
    assert.deepEqual(parseDqlHistory(records, start, end, 3600000), values);
    assert.deepEqual(parseMobileSessionHistory(records, start), values);
    assert.throws(() => parseDqlHistory(records, start + 3600000, end, 3600000), /timeframe/);
    assert.equal(parseMobileSessionHistory(records, start + 3600000), null);
    records[0].timeframe.start = new Date(NaN);
    assert.throws(() => parseDqlHistory(records, start, end, 3600000), /timeframe/);
    assert.equal(parseMobileSessionHistory(records, start), null);
  }
});

test("long history windows are split into contiguous bounded bucket ranges", () => {
  const bucketMs = 15 * 60000;
  const end = 90 * 86400000;
  const chunks = dqlHistoryChunks(0, end, bucketMs);
  assert.equal(chunks[0].startMs, 0);
  assert.equal(chunks[chunks.length - 1].endMs, end);
  for (const [i, chunk] of chunks.entries()) {
    assert.ok((chunk.endMs - chunk.startMs) / bucketMs <= 1400);
    if (i) assert.equal(chunk.startMs, chunks[i - 1].endMs);
  }
  assert.throws(() => dqlHistoryChunks(0, 100, 60), /Invalid/);
});

test("dimension session rates aggregate counts before dividing, with session-weighted shares", () => {
  const records = [
    { country: "US", os: "iOS", numerator: 1, denominator: 2 },
    { country: "US", os: "Android", numerator: 9, denominator: 98 },
    { country: "GB", os: "iOS", numerator: 0, denominator: 10 },
    { country: "Empty", os: "Empty", numerator: 0, denominator: 0 },
  ];
  assert.deepEqual(aggregateDqlDimensions(records, "country"), [
    { name: "US", value: 100, numerator: 10, denominator: 100, avg: 10, unit: "%" },
    { name: "GB", value: 10, numerator: 0, denominator: 10, avg: 0, unit: "%" },
  ]);
  const ios = aggregateDqlDimensions(records, "os").find(slice => slice.name === "iOS");
  assert.equal(ios.denominator, 12);
  assert.equal(ios.numerator, 1);
  assert.ok(Math.abs(ios.avg - 100 / 12) < 1e-12);
  assert.deepEqual(aggregateDqlDimensions([], "os"), []);
  assert.deepEqual(aggregateDqlDimensions([
    { country: "US", os: "iOS", numerator: "2", denominator: "5" },
  ], "country"), [{ name: "US", value: 5, numerator: 2, denominator: 5, avg: 40, unit: "%" }]);
});

test("dimension count queries remain additive and preserve unknown labels", () => {
  assert.deepEqual(aggregateDqlDimensions([
    { country: "US", os: "iOS", value: 2 },
    { country: "US", os: "Android", value: 3 },
    { country: null, os: null, value: 1 },
  ], "country"), [{ name: "US", value: 5 }, { name: "Unknown", value: 1 }]);
});

test("dimension rates reject incomplete, mixed, invalid and impossible counts", () => {
  const valid = { country: "US", os: "iOS", numerator: 1, denominator: 10 };
  for (const invalid of [
    { ...valid, numerator: undefined },
    { ...valid, numerator: "not-a-number" },
    { ...valid, numerator: -1 },
    { ...valid, numerator: 11 },
    { ...valid, denominator: 0 },
    { ...valid, denominator: Infinity },
    { ...valid, os: [] },
    { country: "US", numerator: 1, denominator: 10 },
  ]) assert.throws(() => aggregateDqlDimensions([invalid], "country"), /Dimension query/);
  assert.throws(() => aggregateDqlDimensions([valid, { country: "US", os: "iOS", value: 2 }], "country"), /Dimension query/);
  assert.throws(() => aggregateDqlDimensions([{ ...valid, denominator: Number.MAX_VALUE }, { ...valid, denominator: Number.MAX_VALUE }], "country"), /numeric range/);
});

test("conversion drill-down rows preserve validated numerator and denominator counts", () => {
  assert.deepEqual(parseDqlDrilldownRecords([
    { displayName: "US", value: "75", numerator: "3", denominator: "4" },
  ]), [{ displayName: "US", value: 75, numerator: 3, denominator: 4 }]);
  assert.equal(parseDqlDrilldownRecords([{ displayName: "US", value: 75, numerator: 5, denominator: 4 }]), null);
});

test("built-in mobile metrics produce fully scoped drill, history and dimension queries", () => {
  const { buildDqlHeatQuery } = require("./queries.ts");
  const row = 'app"\\name\n';
  const from = '"2026-11-17T10:00:00Z"';
  const to = '"2026-11-18T10:00:00Z"';
  for (const metric of DEFAULT_HEAT_METRICS.mobile) {
    const main = buildDqlHeatQuery(metric, from, to, "15m");
    const drill = buildDqlDrilldownQuery(metric, from, to, "15m");
    const history = buildDqlDetailQuery(metric.drilldownHistoryQuery, row, from, to, "15m");
    const dimensions = buildDqlDetailQuery(metric.drilldownDimensionQuery, row, from, to);
    const errorRate = metric.label === SESSION_ERROR_RATE_LABEL;
    for (const query of [main, drill, history, dimensions]) {
      assert.ok(query.includes(`from:${from}, to:${to}`));
      assert.doesNotMatch(query, /\$\{/);
    }
    if (errorRate) {
      for (const query of [main, drill, history]) {
        assert.match(query, /timeseries\s+\{\s*errors=sum\(dt\.frontend\.error\.count, rate:1m, default:0/);
        assert.match(query, /activeSessions=countDistinct\(dt\.frontend\.session\.active\.estimated_count, default:0/);
        assert.match(query, /startsWith\(toString\(dt\.rum\.application\.entity\), "MOBILE_APPLICATION-"\)/);
        assert.match(query, /error\.type != "crash"/);
        assert.match(query, /dt\.rum\.user_type != "synthetic"/);
      }
      assert.match(main, /if\(exposure\[\] > 0, errors\[\] \/ exposure\[\], else:0\.0\)/);
      assert.match(drill, /if\(exposure > 0, errors \/ exposure, else:0\.0\)/);
      assert.match(history, /if\(exposure\[\] > 0, errors\[\] \/ exposure\[\], else:0\.0\)/);
      for (const query of [main, drill, history]) assert.match(query, /union:true/);
      assert.match(drill, /by:\{frontend\.name\}/);
      assert.match(history, /frontend\.name ==/);
      assert.match(dimensions, /fetch user\.events/);
      assert.match(dimensions, /"MOBILE_APPLICATION-"/);
      assert.match(dimensions, /characteristics\.has_error == true/);
      assert.match(dimensions, /by:\{country=geo\.country\.name, os=os\.name\}/);
      continue;
    }
    for (const query of [main, drill, history, dimensions]) {
      assert.match(query, /fetch user\.sessions/);
      assert.match(query, /dt\.rum\.application\.type == "mobile"/);
    }
    for (const query of [main, history]) {
      assert.match(query, /nonempty:true/);
      assert.match(query, /interval:15m, time:start_time/);
      assert.match(query, /value=toDouble\(value\[\]\)/);
    }
    assert.match(drill, /by:\{displayName=frontend\.name\}/);
    for (const query of [history, dimensions]) {
      assert.ok(query.includes(`frontend.name == ${JSON.stringify(row)}`));
    }
    assert.match(dimensions, /by:\{country=geo\.country\.name, os=os\.name\}/);
    if (metric.displayUnit === "pct") {
      assert.match(dimensions, /numerator=countIf\(.+\), denominator=count\(\)/);
      assert.match(dimensions, /numerator=toDouble\(numerator\), denominator=toDouble\(denominator\)/);
      assert.match(main, /avg\(sessionRate, default:0\)/);
      assert.match(drill, /value=avg\(sessionRate\)/);
    } else {
      assert.match(dimensions, /value=toDouble\(value\)/);
      assert.match(drill, /value=toDouble\(value\)/);
    }
  }
});

test("Mobile displays errors per active session-minute without rounding small rates to zero", () => {
  const { resolvePersonaHeatMetrics } = require("./constants.ts");
  const { parseDqlHeatResult } = require("./queries.ts");
  const defaults = resolvePersonaHeatMetrics("mobile");
  const errorRate = defaults.find(metric => metric.label === SESSION_ERROR_RATE_LABEL);
  const crashRate = defaults.find(metric => metric.label === "Crash Rate");
  const legacyRates = defaults.filter(metric => metric.label.endsWith("Rate") || metric.label === SESSION_ERROR_RATE_LABEL).map(({ displaySuffix, ...metric }) => metric);
  for (const metrics of [defaults, resolvePersonaHeatMetrics("mobile", legacyRates)]) {
    const mobileErrorRate = metrics.find(metric => metric.label === SESSION_ERROR_RATE_LABEL);
    const mobileCrashRate = metrics.find(metric => metric.label === "Crash Rate");
    const errorResult = parseDqlHeatResult([{ value: [0.125, 3] }], mobileErrorRate);
    assert.deepEqual(errorResult.timeline, [0.125, 3]);
    assert.equal(errorResult.fmt(0.125), "0.125/active session-min");
    assert.equal(errorResult.fmt(0.00001234), "0.00001234/active session-min");
    assert.equal(errorResult.fmt(3), "3/active session-min");
    assert.equal(parseDqlHeatResult([{ value: [0.125, 3] }], mobileCrashRate).fmt(3), "3%");
  }
  assert.deepEqual(parseDqlHeatResult([{ value: [null, 0.125] }], errorRate).timeline, [0, 0.125]);
  const overridden = resolvePersonaHeatMetrics("mobile", [{ ...errorRate, displaySuffix: "" }]);
  assert.equal(parseDqlHeatResult([{ value: [1, 3] }], overridden.find(metric => metric.label === SESSION_ERROR_RATE_LABEL)).fmt(3), "3");
});

test("Mobile Error Rate normalizes non-crash errors by active sessions and remains scoped to the selected mobile app", () => {
  const { buildDqlHeatQuery, buildDqlDrilldownQuery, buildDqlDetailQuery, scopeMobileMetrics } = require("./queries.ts");
  const metric = DEFAULT_HEAT_METRICS.mobile.find(item => item.label === SESSION_ERROR_RATE_LABEL);
  const result = scopeMobileMetrics([metric], "Example App");
  assert.deepEqual(result.unavailable, []);
  const scoped = result.metrics[0];
  const from = '"2026-12-18T10:00:00Z"';
  const to = '"2026-12-18T11:00:00Z"';
  const queries = [
    buildDqlHeatQuery(scoped, from, to, "5m"),
    buildDqlDrilldownQuery(scoped, from, to, "5m"),
    buildDqlDetailQuery(scoped.drilldownHistoryQuery, "Example App", from, to, "5m", scoped),
    buildDqlDetailQuery(scoped.drilldownDimensionQuery, "Example App", from, to, undefined, scoped),
  ];
  for (const query of queries.slice(0, 3)) {
    assert.match(query, /timeseries\s+\{\s*errors=sum\(dt\.frontend\.error\.count, rate:1m, default:0/);
    assert.match(query, /activeSessions=countDistinct\(dt\.frontend\.session\.active\.estimated_count, default:0/);
    assert.match(query, /startsWith\(toString\(dt\.rum\.application\.entity\), "MOBILE_APPLICATION-"\)/);
    assert.match(query, /error\.type != "crash"/);
    assert.match(query, /dt\.rum\.user_type != "synthetic"/);
    assert.match(query, /frontend\.name == "Example App"/);
    assert.doesNotMatch(query, /\$\{appFilter\}|\$\{row\}/);
  }
  assert.match(queries[0], /if\(exposure\[\] > 0, errors\[\] \/ exposure\[\], else:0\.0\)/);
  assert.match(queries[1], /if\(exposure > 0, errors \/ exposure, else:0\.0\)/);
  assert.match(queries[2], /if\(exposure\[\] > 0, errors\[\] \/ exposure\[\], else:0\.0\)/);
  const dimensions = queries[3];
  assert.match(dimensions, /fetch user\.events/);
  assert.match(dimensions, /"MOBILE_APPLICATION-"/);
  assert.match(dimensions, /frontend\.name == "Example App"/);
  assert.match(dimensions, /characteristics\.has_error == true/);
  assert.doesNotMatch(dimensions, /\$\{appFilter\}|\$\{row\}/);
});

test("saved legacy Mobile Error Rate queries migrate to active-session-normalized units and queries", () => {
  const { resolvePersonaHeatMetrics } = require("./constants.ts");
  const defaultMetric = DEFAULT_HEAT_METRICS.mobile.find(item => item.label === SESSION_ERROR_RATE_LABEL);
  const legacyEventRate = {
    ...defaultMetric,
    label: "Error Rate",
    displaySuffix: "%",
    dqlQuery: `fetch user.events, from:\${from}, to:\${to}
| filter dt.rum.application.type == "mobile"
| makeTimeseries errors=countIf(characteristics.has_error == true, default:0), events=count(default:0), interval:\${interval}, nonempty:true
| fieldsAdd value=iCollectArray(if(events[] > 0, toDouble(errors[]) * 100.0 / toDouble(events[]), else:0.0))`,
    drilldownQuery: "old event percentage drilldown",
    drilldownHistoryQuery: "old event percentage history",
    drilldownDimensionQuery: "old event percentage dimensions",
  };
  const legacyPerMinute = {
    ...defaultMetric,
    label: "Error Rate",
    displaySuffix: "/min",
    dqlQuery: "timeseries value=sum(dt.frontend.error.count, rate:1m, default:0)",
    drilldownQuery: "old per-minute drilldown",
    drilldownHistoryQuery: "old per-minute history",
    drilldownDimensionQuery: "old per-minute dimensions",
  };
  for (const legacy of [legacyEventRate, legacyPerMinute]) {
    const resolved = resolvePersonaHeatMetrics("mobile", [legacy]).find(metric => metric.label === SESSION_ERROR_RATE_LABEL);
    assert.equal(resolved.displaySuffix, "/active session-min");
    assert.equal(resolved.dqlQuery, defaultMetric.dqlQuery);
    assert.equal(resolved.drilldownQuery, legacy.drilldownQuery);
    assert.equal(resolved.drilldownHistoryQuery, legacy.drilldownHistoryQuery);
    assert.equal(resolved.drilldownDimensionQuery, legacy.drilldownDimensionQuery);
  }
});

test("migrates the original session-percentage default and partially migrated mobile clones", () => {
  const { resolvePersonaHeatMetrics } = require("./constants.ts");
  const current = DEFAULT_HEAT_METRICS.mobile.find(metric => metric.label === SESSION_ERROR_RATE_LABEL);
  const base = `fetch user.sessions, from:\${from}, to:\${to}
| filter dt.rum.application.type == "mobile"`;
  const indicator = `| fieldsAdd sessionRate=if(coalesce(error.count, 0) > 0, 100.0, else:0.0)`;
  const series = `${indicator}
| makeTimeseries value=avg(sessionRate, default:0), interval:\${interval}, time:start_time`;
  const legacy = {
    ...current,
    label: "Error Rate",
    displaySuffix: "%",
    dqlQuery: `${base}\n${series}`,
    drilldownQuery: `${base}\n| expand frontend.name\n${indicator}\n| summarize value=avg(sessionRate), by:{displayName=frontend.name}`,
    drilldownHistoryQuery: `${base}\n| expand frontend.name\n| filter frontend.name == \${row}\n${series}`,
    drilldownDimensionQuery: `${base}\n| summarize numerator=countIf(coalesce(error.count, 0) > 0), denominator=count(), by:{country=geo.country.name, os=os.name}`,
    warningThreshold: 13,
  };
  for (const [persona, basePersona, saved] of [
    ["mobile", undefined, legacy],
    ["mobile-clone", "mobile", legacy],
    ["mobile", undefined, { ...legacy, dqlQuery: current.dqlQuery }],
  ]) {
    const resolved = resolvePersonaHeatMetrics(persona, [saved], basePersona).find(metric => metric.label === SESSION_ERROR_RATE_LABEL);
    for (const field of ["dqlQuery", "displaySuffix", "drilldownQuery", "drilldownHistoryQuery", "drilldownDimensionQuery"]) {
      assert.equal(resolved[field], current[field], field);
    }
    assert.equal(resolved.warningThreshold, undefined);
  }
  const unrelated = resolvePersonaHeatMetrics("other-clone", [legacy], "digital")[0];
  assert.equal(unrelated.dqlQuery, legacy.dqlQuery);
  const customized = { ...legacy, dqlQuery: "custom mobile error query" };
  assert.deepEqual(resolvePersonaHeatMetrics("mobile-clone", [customized], "mobile")[0], customized);
});

test("migrates incompatible thresholds without changing custom queries", () => {
  const { resolvePersonaHeatMetrics, hasLegacyDigitalErrorRateThresholds } = require("./constants.ts");
  const mobile = {
    ...DEFAULT_HEAT_METRICS.mobile.find(metric => metric.label === SESSION_ERROR_RATE_LABEL),
    label: "Error Rate", displaySuffix: "/1k active session-min",
    dqlQuery: 'timeseries errors=sum(dt.frontend.error.count, rate:1m, default:0), active=avg(dt.frontend.session.active.estimated_count) | fieldsAdd value=errors[] * 1000.0 / active[]',
    warningThreshold: 500, criticalThreshold: 1000,
    drilldownDimensionQuery: `fetch user.events, from:\${from}, to:\${to}
| filter dt.rum.application.type == "mobile"
| filter frontend.name == \${row}
| filter characteristics.has_error == true
| summarize value=count(), by:{country=geo.country.name, os=os.name}
| sort value desc`,
  };
  const converted = resolvePersonaHeatMetrics("mobile", [mobile]).find(metric => metric.label === SESSION_ERROR_RATE_LABEL);
  assert.equal(converted.warningThreshold, 0.5);
  assert.equal(converted.criticalThreshold, 1);
  assert.equal(converted.drilldownDimensionQuery, DEFAULT_HEAT_METRICS.mobile.find(metric => metric.label === SESSION_ERROR_RATE_LABEL).drilldownDimensionQuery);
  const digital = {
    ...DEFAULT_HEAT_METRICS.digital.find(metric => metric.label === SESSION_ERROR_RATE_LABEL),
    label: "Error Rate", dqlQuery: "fetch user.events | filter characteristics.has_page_summary | fieldsAdd __errorCount=1",
    warningThreshold: 5, criticalThreshold: 10,
  };
  assert.equal(hasLegacyDigitalErrorRateThresholds([digital]), true);
  const migrated = resolvePersonaHeatMetrics("digital", [digital]).find(metric => metric.label === SESSION_ERROR_RATE_LABEL);
  assert.equal(migrated.warningThreshold, undefined);
  assert.equal(migrated.criticalThreshold, undefined);
});

test("session-normalized heat and app history use aligned daily chunks", () => {
  const { buildDqlHeatQuery, buildDqlDetailQuery } = require("./queries.ts");
  const metric = DEFAULT_HEAT_METRICS.digital.find(item => item.label === SESSION_ERROR_RATE_LABEL);
  const from = '"2026-12-01T10:01:30Z"', to = '"2026-12-03T10:01:30Z"';
  for (const query of [
    buildDqlHeatQuery(metric, from, to, "1h"),
    buildDqlDetailQuery(metric.drilldownHistoryQuery, "App", from, to, "1h", metric),
  ]) {
    assert.equal((query.match(/\| append \[/g) ?? []).length, 2);
    assert.match(query, /bin\(toTimestamp\("2026-12-01T10:01:30Z"\), 1m\) \+ 1d/);
    assert.match(query, /from:toTimestamp\("2026-12-01T10:01:30Z"\), to:toTimestamp\("2026-12-03T10:01:30Z"\)/);
    assert.doesNotMatch(query, /\$\{/);
  }
});

test("Impact cohorts compare selected conversion dimensions and measured user-action duration groups", () => {
  const { buildConversionCohortComparisonQuery, buildFrontendErrorCohortComparisonQuery, buildUserActionCohortQuery } = require("./queries.ts");
  const conversionMetric = {
    label: "Conversion Rate",
    dqlQuery: `fetch user.events, from:\${from}, to:\${to}
| filter frontend.name == "Astroshop"
| filter dt.rum.user_type == "real_user"
| filter isNotNull(dt.rum.session.id)
| makeTimeseries sessions=countDistinctExact(dt.rum.session.id), converted=countDistinctExact(if(matchesPhrase(view.name, "/cart/checkout/") or matchesPhrase(page.name, "/cart/checkout/"), dt.rum.session.id)), interval:\${interval}
| fieldsAdd value=iCollectArray(if(sessions[] > 0, toDouble(coalesce(converted[], 0)) * 100.0 / toDouble(sessions[]), else:0.0))`,
  };
  const comparison = buildConversionCohortComparisonQuery(conversionMetric, "geo.country.name", "US", "from", "to");
  assert.match(comparison, /__impactDimension = coalesce\(toString\(geo\.country\.name\), "Unknown"\)/);
  assert.match(comparison, /selectedSessions=countDistinctExact\(if\(__impactDimension == "US"/);
  assert.match(comparison, /baselineConverted=countDistinctExact\(if\(\(__impactDimension != "US"\) and/);
  const errorMetric = { metricKey: "dt.frontend.error.count", appScope: "Astroshop" };
  const pageError = buildFrontendErrorCohortComparisonQuery(errorMetric, conversionMetric, "page.name", "/", "from", "to");
  assert.match(pageError, /frontend\.name == "Astroshop"/);
  assert.match(pageError, /errorEvents=countIf\(__impactErrorCount > 0 and toString\(arrayElement\(splitString/);
  assert.match(pageError, /== "\/"/);
  assert.match(pageError, /conversionEvents=countIf\(matchesPhrase\(view\.name/);
  assert.match(pageError, /affectedConverted=countIf\(errorEvents > 0 and conversionEvents > 0\)/);
  assert.match(pageError, /baselineConverted=countIf\(errorEvents == 0 and conversionEvents > 0\)/);
  const appError = buildFrontendErrorCohortComparisonQuery(errorMetric, conversionMetric, "frontend.name", "Astroshop", "from", "to");
  assert.match(appError, /errorEvents=countIf\(__impactErrorCount > 0\)/);
  const unscopedConversion = { ...conversionMetric, dqlQuery: conversionMetric.dqlQuery.replace('| filter frontend.name == "Astroshop"\n', "") };
  const scopedPageError = buildFrontendErrorCohortComparisonQuery(errorMetric, unscopedConversion, "page.name", "/", "from", "to");
  assert.match(scopedPageError, /fetch user\.events, from:from, to:to\n\| filter frontend\.name == "Astroshop"/);
  const placeholderConversion = { ...conversionMetric, dqlQuery: conversionMetric.dqlQuery.replace('| filter frontend.name == "Astroshop"', '| filter ${appFilter}') };
  const placeholderPageError = buildFrontendErrorCohortComparisonQuery(errorMetric, placeholderConversion, "page.name", "/", "from", "to");
  assert.match(placeholderPageError, /frontend\.name == "Astroshop"/);
  assert.doesNotMatch(placeholderPageError, /\$\{appFilter\}/);
  assert.equal(buildFrontendErrorCohortComparisonQuery({ ...errorMetric, appScope: "Other" }, conversionMetric, "page.name", "/", "from", "to"), undefined);
  assert.equal(buildFrontendErrorCohortComparisonQuery({ metricKey: "dt.frontend.error.count" }, conversionMetric, "page.name", "/", "from", "to"), undefined);
  assert.equal(buildFrontendErrorCohortComparisonQuery(errorMetric, { ...conversionMetric, dqlQuery: conversionMetric.dqlQuery.replace('frontend.name == "Astroshop"', 'frontend.name == "Other"') }, "page.name", "/", "from", "to"), undefined);
  const durationMetric = {
    metricKey: "dt.frontend.user_action.duration",
    warningThreshold: 1000,
    appScope: "Astroshop",
  };
  const duration = buildUserActionCohortQuery(durationMetric, conversionMetric, undefined, undefined, "from", "to");
  assert.match(duration, /frontend\.name == "Astroshop"/);
  assert.match(duration, /actionDuration > 10000000000/);
  assert.match(duration, /affectedConverted=countIf\(actionDuration > 10000000000 and converted > 0\)/);
  assert.match(duration, /baselineSessions=countIf\(actionDuration <= 10000000000\)/);
  assert.match(duration, /instance=takeAny\(dt\.rum\.instance\.id\)/);
  assert.match(duration, /affectedInstances=countDistinctExact/);
});
