import type {
  ServiceHealthResult,
  LogErrorsResult,
  HostHealthResult,
  K8sResult,
  SecurityResult,
  DatabaseResult,
  NetworkResult,
  DigitalExpResult,
  DeploymentResult,
  DigitalTimelapseResult,
  PlatformTimelineResult,
  SecurityTimelapseResult,
  HeatMetricConfig,
  MetricDisplayUnit,
} from "./types";

// ─── DQL Query Builders ────────────────────────────────────────────────────

export function followTheRedDimensions(dimensions: string | undefined, defaults: string[]): string[] {
  const legacyFields: Record<string, string> = {
    "dt.entity.host": "dt.smartscape.host",
    "dt.entity.service": "dt.smartscape.service",
    "dt.entity.process_group_instance": "dt.smartscape.process",
    "dt.entity.cloud_application_namespace": "dt.smartscape.k8s_namespace",
  };
  const fields = (dimensions?.trim() ? dimensions.split(",") : defaults).map(dimension => {
    const field = dimension.trim();
    const raw = /^(?:entityName|getNodeName)\((dt\.(?:entity|smartscape)\.[\w.]+)\)$/.exec(field)?.[1] ?? field;
    return legacyFields[raw] ?? raw;
  });
  if (fields.some(field => !/^[a-zA-Z_][\w]*(?:\.[\w-]+)*$/.test(field))) {
    throw new Error("Follow the Red dimensions must be metric field names (for example, dt.smartscape.service).");
  }
  return [...new Set(fields)];
}

export function dimensionMetricKey(value: string): string {
  if (!/^[a-zA-Z_]\w*(?:\.[\w-]+)*$/.test(value)) throw new Error("Invalid metric key for dimension breakdown.");
  return value.includes("-") ? `\`${value}\`` : value;
}

function applicationFilterField(metric: HeatMetricConfig): string | undefined {
  const configured = metric.appFilterField?.trim();
  if (configured) return configured;
  if (isFrontendSessionErrorRateQuery(metric.dqlQuery)) return "frontend.name";
  return /^\s*fetch\s+user\.events(?:\s|,|$)/i.test(metric.dqlQuery ?? "") ? "frontend.name" : undefined;
}

export function scopeDigitalMetrics(metrics: HeatMetricConfig[], appName: string): { metrics: HeatMetricConfig[]; unavailable: string[] } {
  if (!appName) return { metrics, unavailable: [] };
  const scoped: HeatMetricConfig[] = [];
  const unavailable: string[] = [];
  for (const metric of metrics) {
    const custom = metric.type === "dql" || Boolean(metric.dqlQuery?.trim());
    if (custom) {
      const field = applicationFilterField(metric);
      const validField = !!field && /^[a-zA-Z_]\w*(?:\.\w+)*$/.test(field);
      if (!validField || (!supportsAppFilter(metric.dqlQuery) && !isFrontendSessionErrorRateQuery(metric.dqlQuery))) {
        unavailable.push(metric.label);
        continue;
      }
    } else if (!metric.metricKey.startsWith("dt.frontend.") || (metric.denominatorKey && !metric.denominatorKey.startsWith("dt.frontend."))) {
      unavailable.push(metric.label);
      continue;
    }
    scoped.push({ ...metric, appScope: appName });
  }
  return { metrics: scoped, unavailable };
}

export function isMobileTimeseriesMetricQuery(query: string | undefined): boolean {
  if (!query) return false;
  return /^\s*timeseries\s+value\s*=\s*\w+\(dt\.frontend\.mobile\./i.test(query.trim())
    && !/\|\s*(?:append|join|lookup)\b/i.test(query);
}

function supportsMobileFilter(query: string | undefined): boolean {
  return isMobileFrontendErrorRateQuery(query)
    || isMobileTimeseriesMetricQuery(query)
    || (supportsAppFilter(query) && /^\s*fetch\s+user\.(?:events|sessions)\b/i.test(query ?? ""));
}

export function isFrontendSessionErrorRateQuery(query: string | undefined): boolean {
  if (!query) return false;
  return /^\s*timeseries\s+\{\s*errors=sum\(dt\.frontend\.error\.count, rate:1m, default:0, filter:error\.type != "crash"\),\s*activeSessions=countDistinct\(dt\.frontend\.session\.active\.estimated_count, default:0\)\s*\}/.test(query)
    && /filter:\(startsWith\(toString\(dt\.rum\.application\.entity\), "(?:MOBILE_)?APPLICATION-"\) and dt\.rum\.user_type != "synthetic" and isNotNull\(dt\.rum\.user_type\) and \$\{appFilter\}(?: and frontend\.name == (?:\$\{row\}|"(?:[^"\\]|\\.)*"))?\)/.test(query)
    && query.includes("| fieldsAdd samples=iCollectArray(record(ts=getStart(timeframe)+iIndex()*interval, errors=coalesce(errors[], 0), active=coalesce(activeSessions[], 0)))\n| expand samples")
    && !/\|\s*(?:append|join|lookup)\b/i.test(query);
}

export function isMobileFrontendErrorRateQuery(query: string | undefined): boolean {
  return isFrontendSessionErrorRateQuery(query) && (query ?? "").includes('"MOBILE_APPLICATION-"');
}

function supportsMetricAppFilter(query: string | undefined, metric: HeatMetricConfig): boolean {
  return metric.appScopeType === "mobile" ? supportsMobileFilter(query) : supportsAppFilter(query) || isFrontendSessionErrorRateQuery(query);
}

function hasConflictingMobileTypeFilter(query: string): boolean {
  const filters = query.matchAll(/\|\s*filter\s+([^\n|]*)/gi);
  for (const match of filters) {
    if (!/\bdt\.rum\.application\.type\b/i.test(match[1])) continue;
    const values = [...match[1].matchAll(/\bdt\.rum\.application\.type\s*==\s*"([^"]+)"/gi)].map(value => value[1].toLowerCase());
    if (!values.length || values.some(value => value !== "mobile") || /\bor\b/i.test(match[1])) return true;
  }
  return false;
}

export function scopeMobileMetrics(metrics: HeatMetricConfig[], appName: string): { metrics: HeatMetricConfig[]; unavailable: string[] } {
  const scoped: HeatMetricConfig[] = [];
  const unavailable: string[] = [];
  for (const metric of metrics) {
    const custom = metric.type === "dql" || Boolean(metric.dqlQuery?.trim());
    const query = metric.dqlQuery?.trim();
    const supported = custom && supportsMobileFilter(query);
    if (!supported || hasConflictingMobileTypeFilter(query ?? "") || (appName && !frontendFiltersMatchScope(query ?? "", appName))) {
      unavailable.push(metric.label);
      continue;
    }
    scoped.push({ ...metric, appScope: appName || undefined, appScopeType: "mobile" });
  }
  return { metrics: scoped, unavailable };
}

function hasAppFilter(query: string | undefined): boolean {
  if (!query) return false;
  const filter = /\|\s*filter\s+\$\{appFilter\}\s*(?=\||$)/i.exec(query);
  const aggregation = /\|\s*(?:summarize|makeTimeseries|join|append|lookup)\b/i.exec(query);
  return !!filter && (!aggregation || filter.index < aggregation.index) && (query.match(/\bfetch\s+/gi)?.length ?? 0) <= 1;
}

function supportsAppFilter(query: string | undefined): boolean {
  if (!query) return false;
  if (!/^\s*fetch\s+[\w.]+[^\n|]*\n/i.test(query)
    || (query.match(/\bfetch\s+/gi)?.length ?? 0) !== 1
    || /\|\s*(?:join|append|lookup)\b/i.test(query)) return false;
  if (query.includes("${appFilter}")) return hasAppFilter(query);
  return true;
}

function hasExplicitApplicationFilter(query: string, field: string, appName: string): boolean {
  const escapedField = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedValue = JSON.stringify(appName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\|\\s*filter\\s+${escapedField}\\s*==\\s*${escapedValue}\\s*(?=\\r?\\n|\\||$)`).test(query);
}

function applyMobileAppFilter(query: string, metric: HeatMetricConfig): string {
  if (!supportsMobileFilter(query)) throw new Error(`A mobile RUM query is required to scope ${metric.label}.`);
  if (isMobileFrontendErrorRateQuery(query)) {
    const appName = metric.appScope?.trim();
    return query.replace(/\$\{appFilter\}/g, () => appName ? `frontend.name == ${JSON.stringify(appName)}` : "true");
  }
  if (isMobileTimeseriesMetricQuery(query)) {
    const appName = metric.appScope?.trim();
    if (!appName) return query;
    const lines = query.split(/\r?\n/);
    const tsIdx = lines.findIndex(line => /^\s*timeseries\b/i.test(line));
    if (tsIdx < 0) return query;
    let lastTsLine = tsIdx;
    while (lastTsLine + 1 < lines.length && !/^\s*\|/.test(lines[lastTsLine + 1])) lastTsLine++;
    if (!/\bby\s*:\s*\{/.test(lines.slice(tsIdx, lastTsLine + 1).join("\n"))) {
      lines[lastTsLine] = lines[lastTsLine] + `, by:{dt.smartscape.frontend}`;
    }
    lines.splice(lastTsLine + 1, 0,
      `| fieldsAdd __appName=coalesce(getNodeName(dt.smartscape.frontend), toString(dt.smartscape.frontend))`,
      `| filter __appName == ${JSON.stringify(appName)}`
    );
    return lines.join("\n");
  }
  const source = /^\s*fetch\s+user\.(events|sessions)\b/i.exec(query)?.[1].toLowerCase();
  if (!source) throw new Error(`A mobile RUM query is required to scope ${metric.label}.`);
  const lines = query.split(/\r?\n/);
  const fetchIndex = lines.findIndex(line => /^\s*fetch\s+user\.(?:events|sessions)\b/i.test(line));
  const preAggregationLines = () => {
    const aggregationIndex = lines.findIndex(line => /^\s*\|\s*(?:summarize|makeTimeseries|join|append|lookup)\b/i.test(line));
    return lines.slice(0, aggregationIndex < 0 ? lines.length : aggregationIndex);
  };
  const mobileFilterIndex = () => preAggregationLines().findIndex(line => /^\s*\|\s*filter\b.*\bdt\.rum\.application\.type\s*==\s*"mobile"/i.test(line) && !/\bor\b/i.test(line));
  if (mobileFilterIndex() < 0) {
    lines.splice(fetchIndex + 1, 0, '| filter dt.rum.application.type == "mobile"');
  }

  const appName = metric.appScope?.trim();
  if (source === "sessions" && appName) {
    const expandIndex = preAggregationLines().findIndex(line => /^\s*\|\s*expand\s+frontend\.name\b/i.test(line));
    if (expandIndex < 0) {
      const currentMobileFilter = mobileFilterIndex();
      lines.splice(currentMobileFilter >= 0 ? currentMobileFilter + 1 : fetchIndex + 1, 0, '| expand frontend.name');
    }
  }

  const appFilter = appName ? `frontend.name == ${JSON.stringify(appName)}` : "true";
  const hasPlaceholder = lines.some(line => /\|\s*filter\s+.*\$\{appFilter\}/i.test(line));
  if (hasPlaceholder) {
    return lines.map(line => line.replace(/\$\{appFilter\}/g, () => appFilter)).join("\n");
  }
  if (!appName || hasExplicitApplicationFilter(lines.join("\n"), "frontend.name", appName)) return lines.join("\n");

  const preAggregation = preAggregationLines();
  const expandIndex = source === "sessions"
    ? preAggregation.findIndex(line => /^\s*\|\s*expand\s+frontend\.name\b/i.test(line))
    : -1;
  const currentMobileFilter = mobileFilterIndex();
  const insertAfter = source === "sessions" && expandIndex >= 0 ? expandIndex
    : currentMobileFilter >= 0 ? currentMobileFilter
      : fetchIndex;
  lines.splice(insertAfter + 1, 0, `| filter frontend.name == ${JSON.stringify(appName)}`);
  return lines.join("\n");
}

function applyAppFilter(query: string, metric: HeatMetricConfig): string {
  if (!metric.appScope && isFrontendSessionErrorRateQuery(query)) return query.replace(/ and \$\{appFilter\}/g, "");
  if (metric.appScopeType === "mobile") return applyMobileAppFilter(query, metric);
  if (!metric.appScope) return query.replace(/\$\{appFilter\}/g, "true");
  if (!supportsAppFilter(query) && !isFrontendSessionErrorRateQuery(query)) throw new Error(`A safely applicable application filter is required for ${metric.label}.`);
  const filter = appFilter(metric);
  if (query.includes("${appFilter}")) return query.replace(/\$\{appFilter\}/g, () => filter);
  const field = applicationFilterField(metric);
  if (field && hasExplicitApplicationFilter(query, field, metric.appScope)) return query;
  return query.replace(/^(\s*fetch\s+[^\n]*)/i, (_, fetchLine: string) => `${fetchLine}\n| filter ${filter}`);
}

function appFilter(metric: HeatMetricConfig): string {
  if (!metric.appScope) return "true";
  const field = applicationFilterField(metric);
  if (!field || !/^[a-zA-Z_]\w*(?:\.\w+)*$/.test(field)) throw new Error(`Configure a valid application filter field for ${metric.label}.`);
  return `${field} == ${JSON.stringify(metric.appFilterValue?.trim() || metric.appScope)}`;
}

export function buildEntityBreakdownQuery(metricKey: string, entityField: string, from: string, to: string, scale: number, dimension?: string, metric?: HeatMetricConfig): string {
  const fields = followTheRedDimensions(dimension, [entityField]);
  if (fields.length !== 1)
    throw new Error("A Follow the Red query must group by one dimension.");
  const [field] = fields;
  const name = field.startsWith("dt.smartscape.")
    ? `coalesce(getNodeName(${field}), toString(${field}), "Unknown")`
    : `toString(${field})`;
  const entityDimension = entityField ? followTheRedDimensions(undefined, [entityField])[0] : "";
  const ratio = metricKey === "dt.service.request.failure_rate";
  const configuredRatio = metric?.type === "ratio" && metric.denominatorKey;
  if (metric?.type === "ratio" && !metric.denominatorKey) throw new Error("A denominator metric is required for a ratio breakdown.");
  const count = ["dt.service.request.failure_count", "dt.service.request.count"].includes(metricKey);
  const isRequestCount = metricKey === "dt.service.request.count";
  const key = dimensionMetricKey(metricKey);
  const isServiceMetric = metricKey.startsWith("dt.service.");
  const addRequestCount = isServiceMetric && !ratio && !configuredRatio && !isRequestCount;
  const aggregation = ratio
    ? "failures=sum(dt.service.request.failure_count, scalar:true, default:0), requests=sum(dt.service.request.count, scalar:true)"
    : configuredRatio
    ? `failures=${metric.aggregation}(${dimensionMetricKey(metric.metricKey)}, scalar:true), requests=${metric.aggregation}(${dimensionMetricKey(configuredRatio)}, scalar:true)`
    : addRequestCount
    ? `val=${metric?.aggregation ?? (count ? "sum" : "avg")}(${key}, scalar:true), requests=sum(dt.service.request.count, scalar:true, default:0)`
    : `val=${metric?.aggregation ?? (count ? "sum" : "avg")}(${key}, scalar:true)`;
  const value = ratio || configuredRatio ? "if(requests > 0, failures * 100.0 / requests)" : scale === 1 ? "val" : `val * ${scale}`;
  const isRatio = ratio || configuredRatio;
  return `timeseries ${aggregation}, from:${from}, to:${to}, by:{${field}}
| filter isNotNull(${field})
| fieldsAdd avg=${value}
| filter isNotNull(avg)
| sort ${isRatio ? "failures" : "avg"} desc
| limit 10
| fields entityId=${field === entityDimension ? `toString(${field})` : '""'}, dimensionValue=toString(${field}), displayName=${name}, avg${isRatio || addRequestCount ? ", requests" : ""}`;
}

export function buildMetricDimensionQuery(metric: HeatMetricConfig, rowField: string, rowValue: string, chartField: string, from: string, to: string, scale: number): string {
  const field = (value: string) => {
    const parsed = followTheRedDimensions(value, []);
    if (parsed.length !== 1) throw new Error("Each chart requires one metric dimension field.");
    return parsed[0];
  };
  const row = field(rowField);
  const chart = field(chartField);
  if (!Number.isFinite(scale)) throw new Error("Invalid metric scale for dimension breakdown.");
  const ratio = metric.type === "ratio";
  if (ratio && !metric.denominatorKey) throw new Error("A denominator metric is required for a ratio breakdown.");
  const numerator = dimensionMetricKey(metric.metricKey);
  const denominator = metric.denominatorKey ? dimensionMetricKey(metric.denominatorKey) : undefined;
  const aggregation = ratio && denominator
    ? `numerator=${metric.aggregation}(${numerator}, scalar:true), denominator=${metric.aggregation}(${denominator}, scalar:true)`
    : `value=${metric.aggregation}(${numerator}, scalar:true)`;
  const value = ratio ? "if(denominator > 0, numerator * 100.0 / denominator)" : scale === 1 ? "value" : `value * ${scale}`;
  const name = chart.startsWith("dt.smartscape.")
    ? `coalesce(getNodeName(${chart}), toString(${chart}))`
    : `toString(${chart})`;
  return [
    `timeseries ${aggregation}, from:${from}, to:${to}${metric.appScope ? `, filter:frontend.name == ${JSON.stringify(metric.appScope)}` : ""}, by:{${[...new Set([row, chart])].join(", ")}}`,
    `| filter isNotNull(${chart}) and toString(${row}) == ${JSON.stringify(rowValue)}`,
    ...(ratio || scale !== 1 ? [`| fieldsAdd value=${value}`] : []),
    `| filter isNotNull(value)`,
    `| fields name=${name}, value`,
    `| sort value desc`,
    `| limit 8`,
  ].join("\n");
}

function dimensionNumber(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function parseFrontendDimensionRecords(records: Record<string, unknown>[], unit?: string): { name: string; value: number; avg?: number; unit?: string }[] {
  return records.map(record => {
    const count = dimensionNumber(record.count);
    const avg = record.avgVal == null ? undefined : dimensionNumber(record.avgVal);
    if (typeof record.name !== "string" || count === undefined || count < 0 || !Number.isSafeInteger(count)
      || (record.avgVal != null && avg === undefined)) throw new Error("Invalid frontend dimension data returned.");
    return { name: record.name, value: count, avg, unit };
  });
}

export function parseMetricDimensionRecords(records: Record<string, unknown>[], additive: boolean): { name: string; value: number }[] {
  return records.map(record => {
    const value = dimensionNumber(record.value);
    if (typeof record.name !== "string" || value === undefined)
      throw new Error("Dimension query returned an invalid name or metric value.");
    if (additive && value < 0) throw new Error("Negative metric values cannot be displayed as pie shares.");
    return { name: record.name, value };
  });
}

const FRONTEND_CLEAN_PAGE = `arrayElement(splitString(arrayElement(splitString(coalesce(page.name, ""), ";"), 0), "?"), 0)`;
const FRONTEND_FIELDS: Record<string, string> = {
  "dt.frontend.web.page.largest_contentful_paint": "web_vitals.largest_contentful_paint",
  "dt.frontend.web.page.first_contentful_paint": "web_vitals.first_contentful_paint",
  "dt.frontend.web.page.interaction_to_next_paint": "web_vitals.interaction_to_next_paint",
  "dt.frontend.web.navigation.time_to_first_byte": "web_vitals.time_to_first_byte",
  "dt.frontend.user_action.duration": "duration",
  "dt.frontend.web.page.cumulative_layout_shift": "web_vitals.cumulative_layout_shift",
  "dt.rum.useraction.largest_contentful_paint": "web_vitals.largest_contentful_paint",
  "dt.rum.useraction.time_to_first_byte": "web_vitals.time_to_first_byte",
  "dt.rum.useraction.interaction_to_next_paint": "web_vitals.interaction_to_next_paint",
  "dt.rum.useraction.duration": "duration",
};
const FRONTEND_ERRORS = `coalesce(error.csp_violation_count, 0) + coalesce(error.exception_count, 0) + coalesce(error.http_4xx_count, 0) + coalesce(error.http_5xx_count, 0) + coalesce(error.http_other_count, 0)`;

export function frontendDimensionExpression(dimension: string): string {
  const fields = followTheRedDimensions(dimension, []);
  if (fields.length !== 1 || fields[0] !== dimension) throw new Error("A frontend query must use one validated dimension field.");
  const [field] = fields;
  return field === "page.name" ? FRONTEND_CLEAN_PAGE : field;
}

function frontendMetricParts(metricKey: string, metricLabel: string): { filters: string[]; aggregation: string; value: string } {
  const label = metricLabel.toLowerCase();
  const rate = metricKey === "dt.rum.error.count" || (label.includes("error") && label.includes("rate"));
  const count = (metricKey === "dt.frontend.error.count" || metricKey === "dt.rum.error.count") && !rate;
  if (rate || count) return {
    filters: [`| filter characteristics.has_page_summary or characteristics.has_w3c_navigation_timings`, `| fieldsAdd __e = ${FRONTEND_ERRORS}`],
    aggregation: rate ? "errors=countIf(__e > 0), sessions=count()" : "value=sum(__e), sessions=count()",
    value: rate ? "if(sessions > 0, errors * 100.0 / sessions)" : "value",
  };
  const field = FRONTEND_FIELDS[metricKey];
  if (!field) throw new Error(`Frontend breakdown is not supported for ${metricKey}.`);
  const cls = field === "web_vitals.cumulative_layout_shift";
  const duration = field === "duration";
  return {
    filters: [
      `| filter isNotNull(${field})`,
      ...(duration ? [`| filter isNotNull(web_vitals.largest_contentful_paint) and isFalseOrNull(characteristics.has_page_summary)`] : []),
      ...(cls ? [] : [`| fieldsAdd __sample = toLong(${field})`]),
    ],
    aggregation: `value=percentile(${cls ? field : "__sample"}, 75), sessions=count()`,
    value: cls ? "value" : `value / ${duration ? 10000000 : 1000000}`,
  };
}

export function buildFrontendBreakdownQuery(metricKey: string, metricLabel: string, dimension: string, from: string, to: string, appName = ""): string {
  const expression = `toString(${frontendDimensionExpression(dimension)})`;
  const parts = frontendMetricParts(metricKey, metricLabel);
  return [
    `fetch user.events, from:${from}, to:${to}, samplingRatio: 1, scanLimitGBytes: 500`,
    ...(appName ? [`| filter frontend.name == ${JSON.stringify(appName)}`] : []),
    `| filterOut dt.rum.user_type == "synthetic" OR isNull(dt.rum.user_type)`,
    `| filter isNotNull(${dimension})`,
    ...parts.filters,
    `| summarize ${parts.aggregation}, frontendEntityId=takeAny(toString(dt.smartscape.frontend)), frontendName=takeAny(toString(frontend.name)), frontendCount=countDistinctExact(dt.smartscape.frontend), missingFrontend=countIf(isNull(dt.smartscape.frontend)), by:{displayName=${expression}}`,
    `| fieldsAdd avg=${parts.value}`,
    `| filter isNotNull(avg) and avg > 0`,
    `| sort avg desc`,
    `| limit 10`,
    `| fields entityId=if(frontendCount == 1 and missingFrontend == 0, coalesce(frontendEntityId, ""), else:""), entityName=if(frontendCount == 1 and missingFrontend == 0, coalesce(frontendName, displayName), else:""), dimensionValue=displayName, displayName, avg, sessions`,
  ].join("\n");
}

export function buildFrontendHistoryQuery(metricKey: string, metricLabel: string, dimension: string, dimensionValue: string, from: string, to: string, interval: string, appName = ""): string {
  const expression = `toString(${frontendDimensionExpression(dimension)})`;
  const parts = frontendMetricParts(metricKey, metricLabel);
  const value = parts.value.replace(/\b(errors|sessions|value)\b/g, "$1[]");
  const timestamp = (input: string) => input.startsWith('"') ? `toTimestamp(${input})` : input;
  return [
    `fetch user.events, from:${from}, to:${to}, samplingRatio: 1, scanLimitGBytes: 500`,
    ...(appName ? [`| filter frontend.name == ${JSON.stringify(appName)}`] : []),
    `| filterOut dt.rum.user_type == "synthetic" OR isNull(dt.rum.user_type)`,
    `| filter isNotNull(${dimension}) and ${expression} == ${JSON.stringify(dimensionValue)}`,
    ...parts.filters,
    `| makeTimeseries ${parts.aggregation}, from:${timestamp(from)}, to:${timestamp(to)}, interval:${interval}`,
    ...(value === "value[]" ? [] : [`| fieldsAdd value=${value}`]),
    `| fields timeframe, value`,
  ].join("\n");
}

export function buildFrontendGroupedHistoryQuery(metricKey: string, metricLabel: string, dimension: string, values: string[], from: string, to: string, interval: string, appName = ""): string {
  if (!values.length) throw new Error("At least one dimension value is required.");
  const expression = `toString(${frontendDimensionExpression(dimension)})`;
  const parts = frontendMetricParts(metricKey, metricLabel);
  const value = parts.value.replace(/\b(errors|sessions|value)\b/g, "$1[]");
  const timestamp = (input: string) => input.startsWith('"') ? `toTimestamp(${input})` : input;
  return [
    `fetch user.events, from:${from}, to:${to}, samplingRatio: 1, scanLimitGBytes: 500`,
    ...(appName ? [`| filter frontend.name == ${JSON.stringify(appName)}`] : []),
    `| filterOut dt.rum.user_type == "synthetic" OR isNull(dt.rum.user_type)`,
    `| filter isNotNull(${dimension}) and in(${expression}, array(${values.map(value => JSON.stringify(value)).join(", ")}))`,
    ...parts.filters,
    `| makeTimeseries ${parts.aggregation}, by:{dimensionValue=${expression}}, from:${timestamp(from)}, to:${timestamp(to)}, interval:${interval}`,
    ...(value === "value[]" ? [] : [`| fieldsAdd value=${value}`]),
    `| fields dimensionValue, timeframe, value`,
  ].join("\n");
}

export function buildFrontendAffectedHistoryQuery(metric: HeatMetricConfig, rowField: string, rowValue: string, chartField: string, from: string, to: string, interval: string): string {
  const field = FRONTEND_FIELDS[metric.metricKey];
  const cls = field === "web_vitals.cumulative_layout_shift";
  const duration = field === "duration";
  const expectedUnit = cls ? "cls" : duration ? "ms" : "µs->ms";
  if (!field || metric.type === "ratio" || metric.thresholdBucketHours || metric.displayUnit !== expectedUnit
    || !Number.isFinite(metric.warningThreshold)) {
    throw new Error("An event-level warning threshold with verified units is unavailable for this metric.");
  }
  const parts = frontendMetricParts(metric.metricKey, metric.label);
  const row = frontendDimensionExpression(rowField);
  const chart = frontendDimensionExpression(chartField);
  const sample = cls ? field : "__sample";
  const value = cls ? `toDouble(${sample})` : `toDouble(${sample}) / 1000000.0`;
  const inverted = metric.criticalThreshold !== undefined && metric.warningThreshold! > metric.criticalThreshold;
  const timestamp = (input: string) => input.startsWith('"') ? `toTimestamp(${input})` : input;
  return [
    `fetch user.events, from:${from}, to:${to}, samplingRatio: 1, scanLimitGBytes: 500`,
    ...(metric.appScope ? [`| filter frontend.name == ${JSON.stringify(metric.appScope)}`] : []),
    `| filterOut dt.rum.user_type == "synthetic" OR isNull(dt.rum.user_type)`,
    `| filter isNotNull(${rowField}) and toString(${row}) == ${JSON.stringify(rowValue)}`,
    ...parts.filters,
    `| filter isNotNull(${sample})`,
    `| fieldsAdd __dimension=toString(${chart})`,
    `| makeTimeseries total=count(default:0), affected=countIf(${value} ${inverted ? "<=" : ">="} ${metric.warningThreshold}, default:0), by:{name=coalesce(__dimension, "Unknown"), unclassified=isNull(__dimension)}, from:${timestamp(from)}, to:${timestamp(to)}, interval:${interval}`,
    `| limit 501`,
  ].join("\n");
}

function optionalInterval(interval: string): string {
  return interval === "auto" ? "" : `, interval:${interval}`;
}

export function serviceHealthQuery(from: string, to: string, interval = "auto"): string {
  return `timeseries
  err=sum(dt.service.request.failure_count),
  total=sum(dt.service.request.count),
  rt=avg(dt.service.request.response_time),
  from:${from}, to:${to}${optionalInterval(interval)}
| fieldsAdd
  totalErrors=arraySum(err),
  totalRequests=arraySum(total),
  avgRtMs=arrayAvg(rt)/1000000
| fieldsAdd errorRatePct=if(totalRequests>0, toDouble(totalErrors)/toDouble(totalRequests)*100, else:0.0)`;
}

export function logErrorsQuery(from: string, to: string): string {
  return `fetch logs, from:${from}, to:${to}
| filter status == "ERROR" or status == "FATAL"
| makeTimeseries logTimeline = count()
| fieldsAdd totalLogErrors = arraySum(logTimeline)`;
}

export function hostHealthQuery(from: string, to: string): string {
  return `timeseries
  cpu=avg(dt.host.cpu.usage),
  mem=avg(dt.host.memory.usage),
  from:${from}, to:${to}, by:{dt.entity.host}
| fieldsAdd avgCpu=arrayAvg(cpu), avgMem=arrayAvg(mem)
| summarize
  avgCpuPct=avg(avgCpu),
  avgMemPct=avg(avgMem),
  highCpuHosts=countIf(avgCpu>80),
  highMemHosts=countIf(avgMem>85),
  totalHosts=count(),
  cpuTimeline=collectArray(avgCpu)`;
}

export function k8sQuery(from: string, to: string): string {
  return `fetch events, from:${from}, to:${to}
| filter event.type == "KUBERNETES_POD_RESTART_RATE_HIGH" or event.type == "KUBERNETES_CONTAINER_OOM_KILL" or event.type == "KUBERNETES_NODE_UNSCHEDULABLE" or (isNotNull(dt.entity.cloud_application_namespace) and (matchesPhrase(event.title, "restart") or matchesPhrase(event.title, "CrashLoop")))
| summarize
  totalPodRestarts=countIf(event.type == "KUBERNETES_POD_RESTART_RATE_HIGH" or event.type == "KUBERNETES_CONTAINER_OOM_KILL" or matchesPhrase(event.title, "restart") or matchesPhrase(event.title, "CrashLoop")),
  totalNotReadyPods=countIf(event.type == "KUBERNETES_NODE_UNSCHEDULABLE")`;
}

export function securityQuery(_from: string, _to: string): string {
  return `fetch events, from:now()-90d, to:now()
| filter event.type == "VULNERABILITY_STATE_REPORT_EVENT" and vulnerabilityStatus == "OPEN"
| summarize
  criticalVulns=countIf(vulnerabilityRiskLevel=="CRITICAL"),
  highVulns=countIf(vulnerabilityRiskLevel=="HIGH"),
  mediumVulns=countIf(vulnerabilityRiskLevel=="MEDIUM"),
  totalVulns=count()`;
}

export function attacksQuery(from: string, to: string): string {
  return `fetch events, from:${from}, to:${to}
| filter event.type == "ATTACK_CANDIDATE_EVENT" or event.type == "SECURITY_ATTACK_DETECTION_EVENT"
| summarize
  totalAttacks=count(),
  exploitedAttacks=countIf(attack.state=="EXPLOITING" or attack.state=="EXPLOITED")`;
}

export function databaseQuery(from: string, to: string, interval = "auto"): string {
  return `timeseries
  rt=avg(dt.service.request.response_time),
  err=sum(dt.service.request.failure_count),
  total=sum(dt.service.request.count),
  from:${from}, to:${to}${optionalInterval(interval)}
| fieldsAdd
  avgRtMs=arrayAvg(rt)/1000000,
  totalErrors=arraySum(err),
  totalRequests=arraySum(total)
| fieldsAdd slowQueries=if(avgRtMs>500, totalRequests, else:0)`;
}

export function networkQuery(from: string, to: string): string {
  return `fetch events, from:${from}, to:${to}
| filter event.type == "CUSTOM_INFO" and (event.category == "CONNECTIVITY" or matchesPhrase(event.title, "network") or matchesPhrase(event.title, "connect"))
| summarize connectivityEvents=count()`;
}

export function networkErrorsQuery(from: string, to: string): string {
  return `timeseries
  retx=sum(dt.process.network.packets.re_tx),
  from:${from}, to:${to}
| summarize totalNetErrors=sum(arraySum(retx))`;
}

export function digitalExpQuery(from: string, to: string, appName = ""): string {
  return `fetch user.events, from:${from}, to:${to}${appName ? `\n| filter frontend.name == ${JSON.stringify(appName)}` : ""}
| filter dt.rum.user_type != "robot"
| summarize
  totalSessions=countDistinct(dt.rum.session.id),
  totalEvents=count(),
  totalErrors=countIf(characteristics.has_error == true),
  avgLcpMs=avg(web_vitals.largest_contentful_paint)/1000000.0,
  avgTtfbMs=avg(web_vitals.time_to_first_byte)/1000000.0,
  avgFcpMs=avg(web_vitals.first_contentful_paint)/1000000.0,
  avgDurationMs=avg(duration)/1000000.0
| fieldsAdd sessionErrorRatePct=if(totalEvents>0, toDouble(totalErrors)/toDouble(totalEvents)*100, else:0)`;
}

export function syntheticQuery(from: string, to: string): string {
  return `fetch events, from:${from}, to:${to}
| filter event.type == "SYNTHETIC_NODE_OUTAGE" or event.type == "SYNTHETIC_TEST_EXECUTION_FAILED"
| summarize syntheticFailures=count()`;
}

export function deploymentQuery(from: string, to: string): string {
  return `fetch events, from:${from}, to:${to}
| filter event.type == "DEPLOYMENT_EVENT" or event.type == "APPLICATION_DEPLOYMENT" or event.type == "CUSTOM_DEPLOYMENT"
| summarize totalDeployments=count()`;
}

export function deploymentTimelineQuery(from: string, to: string, interval = "auto"): string {
  return `fetch events, from:${from}, to:${to}
| filter event.type == "DEPLOYMENT_EVENT" or event.type == "APPLICATION_DEPLOYMENT" or event.type == "CUSTOM_DEPLOYMENT"
| fieldsAdd _c = 1.0
| makeTimeseries { value = sum(_c) }${optionalInterval(interval)}`;
}

export function davisProblemsQuery(from: string, to: string): string {
  return `fetch dt.davis.problems, from:${from}, to:${to}
| filter event.status == "ACTIVE"
| summarize count=count(), titles=collectDistinct(event.name)`;
}

// Count problems opened per bucket — buckets by problem open time (timestamp),
// not by whether a problem is currently ACTIVE. No status filter intentional:
// we want to show when problems were created, not where they persist to.
export function davisProblemsRawQuery(from: string, to: string, interval: string): string {
  return `fetch dt.davis.problems, from:${from}, to:${to}
| makeTimeseries count=count(), interval:${interval}`;
}

export function parseDavisProblemsTimeseries(records: DqlRecord[] | undefined): number[] | null {
  const r = records?.[0];
  if (!r) return null;
  const arr = r["count"];
  if (!Array.isArray(arr)) return null;
  const counts = (arr as unknown[]).map((v) => (typeof v === "number" ? Math.round(v) : 0));
  return counts.some((c) => c > 0) ? counts : null;
}

// Per-bucket RUM timelapse — drives Digital Experience heat strip
// Query is verbatim from user-confirmed working Frontend Overview / User Journey app queries.
// Only addition: from:/to: on the fetch line. Field names, spacing, and overwrite pattern preserved.
export function digitalTimelapseQuery(from: string, to: string, _interval = "auto", appName = ""): string {
  return `fetch user.events, from:${from}, to:${to}, scanLimitGBytes: 500${appName ? `\n| filter frontend.name == ${JSON.stringify(appName)}` : ""}
| filterOut dt.rum.user_type == "synthetic" OR isNull(dt.rum.user_type)
| filter characteristics.has_page_summary or characteristics.has_w3c_navigation_timings
| fieldsAdd web_vitals.largest_contentful_paint = web_vitals.largest_contentful_paint / 1000000
| makeTimeseries { timeseries = percentile(web_vitals.largest_contentful_paint, 75), value = percentile(web_vitals.largest_contentful_paint, 75, scalar: true) }`;
}

// Per-bucket host CPU/mem timelapse (no by: → truly temporal) — drives Platform heat strip
export function platformTimelineQuery(from: string, to: string, interval = "auto"): string {
  return `timeseries
  cpu=avg(dt.host.cpu.usage),
  mem=avg(dt.host.memory.usage),
  from:${from}, to:${to}${optionalInterval(interval)}`;
}

export function workflowQuery(from: string, to: string): string {
  return `fetch events, from:${from}, to:${to}
| filter event.type == "WORKFLOW_EXECUTION_FAILED" or (event.type == "CUSTOM_INFO" and matchesPhrase(event.title, "workflow") and matchesPhrase(event.title, "fail"))
| summarize workflowFailures=count()`;
}

// ─── Result Parsers ────────────────────────────────────────────────────────

type DqlRecord = Record<string, unknown>;

function num(record: DqlRecord, key: string, def = 0): number {
  const v = record[key];
  if (v == null) return def;
  const n = Number(v);
  return isFinite(n) ? n : def;
}

function arr(record: DqlRecord, key: string): number[] {
  const v = record[key];
  if (!Array.isArray(v)) return [];
  return (v as unknown[]).map((x) => (x == null ? 0 : Number(x))).filter(isFinite);
}

export function parseServiceHealth(records: DqlRecord[] | undefined): ServiceHealthResult | null {
  const r = records?.[0];
  if (!r) return null;
  return {
    totalErrors: num(r, "totalErrors"),
    totalRequests: num(r, "totalRequests"),
    avgRtMs: num(r, "avgRtMs"),
    errorRatePct: num(r, "errorRatePct"),
    rtTimeline: arr(r, "rt").map((v) => v / 1000000),
    errorTimeline: arr(r, "err"),
    requestTimeline: arr(r, "total"),
  };
}

export function parseLogErrors(records: DqlRecord[] | undefined): LogErrorsResult | null {
  const r = records?.[0];
  if (!r) return null;
  return { totalLogErrors: num(r, "totalLogErrors"), logTimeline: arr(r, "logTimeline") };
}

export function parseHostHealth(records: DqlRecord[] | undefined): HostHealthResult | null {
  const r = records?.[0];
  if (!r) return null;
  return {
    avgCpuPct: num(r, "avgCpuPct"),
    avgMemPct: num(r, "avgMemPct"),
    highCpuHosts: num(r, "highCpuHosts"),
    highMemHosts: num(r, "highMemHosts"),
    totalHosts: num(r, "totalHosts"),
    cpuTimeline: arr(r, "cpuTimeline"),
  };
}

export function parseK8s(records: DqlRecord[] | undefined): K8sResult | null {
  const r = records?.[0];
  if (!r) return null;
  return {
    totalPodRestarts: num(r, "totalPodRestarts"),
    totalNotReadyPods: num(r, "totalNotReadyPods"),
  };
}

export function parseSecurity(secRecords: DqlRecord[] | undefined, attackRecords: DqlRecord[] | undefined): SecurityResult | null {
  const s = secRecords?.[0] ?? {};
  const a = attackRecords?.[0] ?? {};
  if (!secRecords?.[0] && !attackRecords?.[0]) return null;
  return {
    criticalVulns: num(s, "criticalVulns"),
    highVulns: num(s, "highVulns"),
    mediumVulns: num(s, "mediumVulns"),
    totalAttacks: num(a, "totalAttacks"),
    exploitedAttacks: num(a, "exploitedAttacks"),
  };
}

export function parseDatabase(records: DqlRecord[] | undefined): DatabaseResult | null {
  const r = records?.[0];
  if (!r) return null;
  return {
    avgRtMs: num(r, "avgRtMs"),
    totalErrors: num(r, "totalErrors"),
    slowQueries: num(r, "slowQueries"),
    rtTimeline: arr(r, "rt").map((v) => v / 1000000),
  };
}

export function parseNetwork(errRecords: DqlRecord[] | undefined, connRecords: DqlRecord[] | undefined): NetworkResult | null {
  const e = errRecords?.[0] ?? {};
  const c = connRecords?.[0] ?? {};
  if (!errRecords?.[0] && !connRecords?.[0]) return null;
  return {
    totalNetErrors: num(e, "totalNetErrors"),
    connectivityEvents: num(c, "connectivityEvents"),
  };
}

export function parseDigitalExp(dxRecords: DqlRecord[] | undefined, synthRecords: DqlRecord[] | undefined): DigitalExpResult | null {
  const d = dxRecords?.[0] ?? {};
  const s = synthRecords?.[0] ?? {};
  if (!dxRecords?.[0] && !synthRecords?.[0]) return null;
  return {
    sessionErrorRatePct: num(d, "sessionErrorRatePct"),
    totalSessions: num(d, "totalSessions"),
    totalErrors: num(d, "totalErrors"),
    avgLcpMs: num(d, "avgLcpMs"),
    avgTtfbMs: num(d, "avgTtfbMs"),
    avgFcpMs: num(d, "avgFcpMs"),
    avgDurationMs: num(d, "avgDurationMs"),
    avgApdex: num(d, "avgApdex"),
    syntheticFailures: num(s, "syntheticFailures"),
    lcpTimeline: arr(d, "lcpTimeline"),
  };
}

export function parseDigitalTimelapse(records: DqlRecord[] | undefined): DigitalTimelapseResult | null {
  const r = records?.[0];
  if (!r) return null;
  // Field name "timeseries" matches the makeTimeseries output field in the proven query pattern
  const lcpTimeline = arr(r, "timeseries");
  const eventCountTl = arr(r, "eventCount");
  if (lcpTimeline.length < 2) return null;
  return {
    errorRateTimeline: [],
    durationTimeline: [],
    lcpTimeline,
    ttfbTimeline: [],
    eventsTimeline: eventCountTl,
  };
}

export function parsePlatformTimeline(records: DqlRecord[] | undefined): PlatformTimelineResult | null {
  const r = records?.[0];
  if (!r) return null;
  const cpuTimeline = arr(r, "cpu");
  const memTimeline = arr(r, "mem");
  if (cpuTimeline.length === 0) return null;
  return { cpuTimeline, memTimeline };
}

export function parseDeploymentTimeline(records: DqlRecord[] | undefined): boolean[] | null {
  const r = records?.[0];
  if (!r) return null;
  const values = arr(r, "value");
  if (values.length < 2) return null;
  if (!values.some((v) => v > 0)) return null;
  return values.map((v) => v > 0);
}

export interface DavisProblemsResult { count: number; titles: string[] }

export function parseDavisProblems(records: DqlRecord[] | undefined): DavisProblemsResult | null {
  const r = records?.[0];
  if (!r) return null;
  const count = num(r, "count");
  if (count === 0) return null;
  const rawTitles = r["titles"];
  const titles: string[] = Array.isArray(rawTitles)
    ? (rawTitles as unknown[]).filter((t): t is string => typeof t === "string")
    : [];
  return { count, titles };
}

export function parseDeployments(deployRecords: DqlRecord[] | undefined, workflowRecords: DqlRecord[] | undefined): DeploymentResult | null {
  const d = deployRecords?.[0] ?? {};
  const w = workflowRecords?.[0] ?? {};
  if (!deployRecords?.[0] && !workflowRecords?.[0]) return null;
  return {
    totalDeployments: num(d, "totalDeployments"),
    workflowFailures: num(w, "workflowFailures"),
    releaseEvents: num(d, "totalDeployments"),
  };
}

// ─── Security timelapse (attack events per bucket) ─────────────────────────

// makeTimeseries always produces a full timeline for the time range (zero-filled when no attacks),
// so the heat strip correctly shows flat/normal when quiet and spikes during actual attack bursts
export function securityTimelapseQuery(from: string, to: string, _interval = "auto"): string {
  return `fetch events, from:${from}, to:${to}
| filter event.type == "ATTACK_CANDIDATE_EVENT" or event.type == "SECURITY_ATTACK_DETECTION_EVENT"
| fieldsAdd _c = 1.0
| makeTimeseries { timeseries = sum(_c) }`;
}

export function parseSecurityTimelapse(records: DqlRecord[] | undefined): SecurityTimelapseResult | null {
  const r = records?.[0];
  if (!r) return null;
  const attackTimeline = arr(r, "timeseries");
  if (attackTimeline.length < 2) return null;
  return { attackTimeline };
}

// ─── Custom Heat Metrics Query ─────────────────────────────────────────────

export function buildCustomHeatQuery(metrics: HeatMetricConfig[], from: string, to: string, interval: string): string {
  const standard = metrics.filter((m) => m.type !== "dql" && !m.dqlQuery?.trim());
  if (standard.length === 0) return "fetch logs | limit 0";
  const scopes = new Set(standard.map((metric) => metric.appScope ?? ""));
  if (scopes.size > 1) throw new Error("Cannot combine metrics with different application scopes.");
  const scope = standard[0].appScope;
  if (scope && standard.some((metric) => !metric.metricKey.startsWith("dt.frontend.") || (metric.denominatorKey && !metric.denominatorKey.startsWith("dt.frontend.")))) {
    throw new Error("A metric does not support frontend application filtering.");
  }
  const fields = standard.flatMap((m, i) => {
    if (m.type === "ratio" && m.denominatorKey) {
      return [`  m${i}_n=${m.aggregation}(${m.metricKey})`, `  m${i}_d=${m.aggregation}(${m.denominatorKey})`];
    }
    return [`  m${i}=${m.aggregation}(${m.metricKey})`];
  }).join(",\n");
  return `timeseries\n${fields},\n    interval:${interval}, from:${from}, to:${to}${scope ? `, filter:frontend.name == ${JSON.stringify(scope)}` : ""}`;
}

function expandFrontendRateChunks(template: string, from: string, to: string): string {
  const now = Date.now();
  const start = resolveDqlTimeframeEnd(from, now);
  const end = resolveDqlTimeframeEnd(to, now);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error("Invalid error-rate timeframe.");
  const firstBoundary = Math.floor(start / 60000) * 60000 + 86400000;
  const rawCount = end <= firstBoundary ? 1 : 1 + Math.ceil((end - firstBoundary) / 86400000);
  if (rawCount > 4096) return 'data record(iqError="Error rate supports up to 4096 daily chunks. Select a shorter timeframe.")';
  // DQL has a ~1000 expression limit. Each chunk uses ~33 expressions; keep total ≤ 15 chunks for safety.
  const chunkDays = rawCount > 20 ? Math.ceil(rawCount / 15) : 1;
  const count = rawCount > 20 ? 1 + Math.ceil((rawCount - 1) / chunkDays) : rawCount;
  const marker = "| expand samples";
  const split = template.indexOf(marker) + marker.length;
  const source = template.slice(0, split);
  const remainder = template.slice(split);
  const boundary = (index: number) => `bin(toTimestamp(${from}), 1m) + ${index * chunkDays}d`;
  const sources = Array.from({ length: count }, (_, index) => source
    .replace(/\$\{from\}/g, () => index === 0 ? from : boundary(index))
    .replace(/\$\{to\}/g, () => index === count - 1 ? to : boundary(index + 1)));
  return sources[0] + sources.slice(1).map(part => `\n| append [${part}\n]`).join("") + remainder;
}

export function buildDqlHeatQuery(metric: HeatMetricConfig, from: string, to: string, interval: string): string {
  if (!metric.dqlQuery?.trim()) return "fetch logs | limit 0";
  if ((metric.appScope || metric.appScopeType === "mobile") && !supportsMetricAppFilter(metric.dqlQuery, metric)) throw new Error(`A pre-aggregation application filter is required for ${metric.label}.`);
  if (isFrontendSessionErrorRateQuery(metric.dqlQuery)) {
    const scoped = applyAppFilter(metric.dqlQuery, metric);
    return expandFrontendRateChunks(scoped, from, to)
      .replace(/\$\{from\}/g, () => from)
      .replace(/\$\{to\}/g, () => to)
      .replace(/\$\{interval\}/g, interval);
  }
  // 1. Substitute any placeholders the user included
  let query = metric.dqlQuery
    .replace(/\$\{from\}/g, from)
    .replace(/\$\{to\}/g, to)
    .replace(/\$\{interval\}/g, interval);
  // 2. On every fetch line, inject from/to if not already present
  query = query.split("\n").map((line) => {
    if (!/^\s*fetch\s/.test(line)) return line;
    let result = line.trimEnd();
    if (!result.includes("from:")) result += `, from:${from}`;
    if (!result.includes("to:")) result += `, to:${to}`;
    return result;
  }).join("\n");
  return applyAppFilter(query, metric);
}

export function isMobileSessionDrilldown(metric: HeatMetricConfig): boolean {
  const sessionCountQuery = /^\s*fetch\s+user\.sessions(?:\s*,\s*from\s*:\s*\$\{from\}\s*,\s*to\s*:\s*\$\{to\})?\s*\|\s*filter\s+dt\.rum\.application\.type\s*==\s*"mobile"\s*\|\s*makeTimeseries\s+value\s*=\s*count\(\)\s*,\s*interval\s*:\s*\$\{interval\}\s*,\s*time\s*:\s*start_time\s*$/;
  return !metric.drilldownQuery?.trim() && metric.dimensionConfig?.dimensions.trim() === "frontend.name" && sessionCountQuery.test(metric.dqlQuery ?? "");
}

export function getMobileErrorDrilldownFrontend(metric: HeatMetricConfig): string | undefined {
  const literal = String.raw`("(?:[^"\\]|\\.)*")`;
  const main = new RegExp(String.raw`^\s*timeseries\s+value\s*=\s*sum\s*\(\s*dt\.frontend\.error\.count\s*\)\s*,\s*filter\s*:\s*frontend\.name\s*==\s*${literal}\s*,\s*from\s*:\s*\$\{from\}\s*,\s*to\s*:\s*\$\{to\}\s*,\s*interval\s*:\s*\$\{interval\}\s*$`).exec(metric.dqlQuery ?? "");
  const drill = new RegExp(String.raw`^\s*timeseries\s+value\s*=\s*sum\s*\(\s*dt\.frontend\.error\.count\s*,\s*scalar\s*:\s*true\s*\)\s*,\s*by\s*:\s*\{\s*frontend\.name\s*,\s*error\.type\s*\}\s*,\s*filter\s*:\s*frontend\.name\s*==\s*${literal}\s*,\s*from\s*:\s*\$\{from\}\s*,\s*to\s*:\s*\$\{to\}\s*\|\s*fields\s+displayName\s*=\s*concat\s*\(\s*frontend\.name\s*,\s*" / "\s*,\s*coalesce\s*\(\s*error\.type\s*,\s*"Unknown"\s*\)\s*\)\s*,\s*value\s*\|\s*sort\s+value\s+desc\s*$`).exec(metric.drilldownQuery ?? "");
  if (!main || !drill) return undefined;
  try {
    const frontend: unknown = JSON.parse(main[1]);
    const drillFrontend: unknown = JSON.parse(drill[1]);
    return typeof frontend === "string" && frontend.trim() && frontend === drillFrontend ? frontend : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function conversionDimensions(dimensions: string): { fields: string[]; displayName: string } {
  const fields = followTheRedDimensions(dimensions, []);
  if (!fields.length) throw new Error("Enter at least one conversion dimension.");
  if (fields.some(field => !/^[a-zA-Z_]\w*(?:\.\w+)*$/.test(field))) throw new Error("Conversion dimensions must be simple field names.");
  const names = fields.map(field => `coalesce(toString(${field}), "Unknown")`);
  return { fields, displayName: names.length === 1 ? names[0] : `concat(${names.join(', " / ", ')})` };
}

interface RumConversionParts {
  prefix: string;
  denominator: string;
  session: string;
  numerator: string;
  predicate: string;
}

function rumConversionParts(query: string): RumConversionParts | undefined {
  const match = /^([\s\S]*?)\|\s*makeTimeseries\s+(\w+)\s*=\s*countDistinctExact\s*\(\s*(dt\.rum\.session\.id)\s*\)\s*,\s*(\w+)\s*=\s*countDistinctExact\s*\(\s*if\s*\(\s*(matchesPhrase\s*\(\s*view\.name\s*,\s*"(?:[^"\\]|\\.)*"\s*\)\s+or\s+matchesPhrase\s*\(\s*page\.name\s*,\s*"(?:[^"\\]|\\.)*"\s*\))\s*,\s*dt\.rum\.session\.id\s*\)\s*\)\s*,\s*interval\s*:\s*\$\{interval\}\s*\|\s*fieldsAdd\s+value\s*=\s*([\s\S]+)$/i.exec(query);
  if (!match) return undefined;
  const [, prefix, denominator, session, numerator, predicate, expression] = match;
  const expected = new RegExp(`^iCollectArray\\(if\\(${denominator}\\[\\]>0,toDouble\\(coalesce\\(${numerator}\\[\\],0\\)\\)\\*100(?:\\.0)?/toDouble\\(${denominator}\\[\\]\\),else:0(?:\\.0)?\\)\\)$`, "i");
  if (!/^\s*fetch\s+user\.events\b/i.test(prefix)
    || prefix.split("|").slice(1).some(part => !/^\s*filter\s+/i.test(part))
    || !expected.test(expression.replace(/\s+/g, ""))) return undefined;
  return { prefix, denominator, session, numerator, predicate };
}

function conversionTimeframePrefix(prefix: string, from: string, to: string): string {
  return prefix.replace(/\$\{from\}/g, from).replace(/\$\{to\}/g, to);
}

export function buildConversionCohortComparisonQuery(metric: HeatMetricConfig, dimensions: string, selectedRow: string, from: string, to: string): string | undefined {
  const query = metric.dqlQuery?.trim() ?? "";
  const scopedQuery = metric.appScope || metric.appScopeType === "mobile" ? applyAppFilter(query, metric) : query;
  const rum = metric.drilldownQuery?.trim() ? undefined : rumConversionParts(scopedQuery);
  if (!rum) return undefined;
  const { displayName } = conversionDimensions(dimensions);
  const selected = JSON.stringify(selectedRow);
  const cohort = `__impactDimension == ${selected}`;
  const selectedConverted = `(${cohort}) and (${rum.predicate})`;
  const other = `__impactDimension != ${selected}`;
  const otherConverted = `(${other}) and (${rum.predicate})`;
  return `${conversionTimeframePrefix(rum.prefix, from, to)}
| fieldsAdd __impactDimension = ${displayName}
| summarize selectedSessions=countDistinctExact(if(${cohort}, ${rum.session})), selectedConverted=countDistinctExact(if(${selectedConverted}, ${rum.session})), baselineSessions=countDistinctExact(if(${other}, ${rum.session})), baselineConverted=countDistinctExact(if(${otherConverted}, ${rum.session}))`;
}

function frontendFiltersMatchScope(query: string, appName: string): boolean {
  const filters = /\|\s*filter\s+frontend\.name\s*==\s*("(?:[^"\\]|\\.)*")/gi;
  let match: RegExpExecArray | null;
  while ((match = filters.exec(query))) {
    try {
      if (JSON.parse(match[1]) !== appName) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function buildFrontendErrorCohortComparisonQuery(metric: HeatMetricConfig, conversionMetric: HeatMetricConfig, dimensionField: string | undefined, dimensionValue: string | undefined, from: string, to: string): string | undefined {
  if (!["dt.frontend.error.count", "dt.rum.error.count"].includes(metric.metricKey)
    || !["page.name", "frontend.name"].includes(dimensionField ?? "")
    || dimensionValue === undefined) return undefined;
  const metricApp = metric.appFilterValue?.trim() || metric.appScope?.trim();
  const conversionApp = conversionMetric.appFilterValue?.trim() || conversionMetric.appScope?.trim();
  if (metricApp && conversionApp && metricApp !== conversionApp) return undefined;
  const appName = metricApp || conversionApp || (dimensionField === "frontend.name" ? dimensionValue : undefined);
  if (!appName || (dimensionField === "frontend.name" && dimensionValue !== appName)) return undefined;

  const conversionQuery = conversionMetric.dqlQuery?.trim() ?? "";
  if (!supportsAppFilter(conversionQuery)) return undefined;
  const appFilterMetric = { ...conversionMetric, appScope: appName, appFilterValue: appName, appFilterField: "frontend.name" };
  const scopedConversionQuery = applyAppFilter(conversionQuery, appFilterMetric);
  const rum = conversionMetric.drilldownQuery?.trim() ? undefined : rumConversionParts(scopedConversionQuery);
  if (!rum) return undefined;

  let prefix = conversionTimeframePrefix(rum.prefix, from, to);
  if (!frontendFiltersMatchScope(prefix, appName)) return undefined;
  if (!hasExplicitApplicationFilter(prefix, "frontend.name", appName)) {
    prefix = prefix.replace(/^(\s*fetch\s+user\.events[^\n]*)/i, (_, fetchLine: string) => `${fetchLine}\n| filter frontend.name == ${JSON.stringify(appName)}`);
  }

  const pageError = dimensionField === "page.name"
    ? ` and toString(${frontendDimensionExpression(dimensionField)}) == ${JSON.stringify(dimensionValue)}`
    : "";
  return `${prefix}
| filter dt.rum.user_type == "real_user"
| filter isNotNull(dt.rum.session.id)
| fieldsAdd __impactErrorCount = ${FRONTEND_ERRORS}
| summarize errorEvents=countIf(__impactErrorCount > 0${pageError}), conversionEvents=countIf(${rum.predicate}), by:{session=dt.rum.session.id}
| summarize affectedSessions=countIf(errorEvents > 0), affectedConverted=countIf(errorEvents > 0 and conversionEvents > 0), baselineSessions=countIf(errorEvents == 0), baselineConverted=countIf(errorEvents == 0 and conversionEvents > 0)`;
}

export function buildUserActionCohortQuery(metric: HeatMetricConfig, conversionMetric: HeatMetricConfig, dimensionField: string | undefined, dimensionValue: string | undefined, from: string, to: string): string | undefined {
  if (metric.metricKey !== "dt.frontend.user_action.duration") return undefined;
  const rum = conversionMetric.drilldownQuery?.trim() ? undefined : rumConversionParts(conversionMetric.dqlQuery?.trim() ?? "");
  if (!rum) return undefined;
  if ((dimensionField && !/^[a-zA-Z_]\w*(?:\.[\w-]+)*$/.test(dimensionField))
    || (dimensionField && dimensionValue === undefined)) return undefined;
  const threshold = metric.warningThreshold ?? metric.criticalThreshold;
  if (threshold === undefined || !Number.isFinite(threshold) || threshold < 0) return undefined;
  const scope = metric.appScope?.trim() || conversionMetric.appScope?.trim();
  const frontend = dimensionField === "frontend.name" ? dimensionValue : scope;
  const actionDimension = dimensionField && dimensionField !== "frontend.name"
    ? `${dimensionField} == ${JSON.stringify(dimensionValue)} and `
    : "";
  const appFilter = frontend ? `\n| filter frontend.name == ${JSON.stringify(frontend)}` : "";
  const thresholdNs = threshold * 10000000;
  if (!Number.isFinite(thresholdNs)) return undefined;
  return `fetch user.events, from:${from}, to:${to}${appFilter}
| filter dt.rum.user_type == "real_user"
| filter isNotNull(dt.rum.session.id)
| fieldsAdd __impactActionDuration = if(${actionDimension}isNotNull(duration) and isNotNull(web_vitals.largest_contentful_paint) and isFalseOrNull(characteristics.has_page_summary), toLong(duration)), __impactConverted = if(${rum.predicate}, 1, else:0)
| summarize actionDuration=percentile(__impactActionDuration, 75), converted=countDistinctExact(if(__impactConverted == 1, dt.rum.session.id)), instance=takeAny(dt.rum.instance.id), by:{session=dt.rum.session.id}
| filter isNotNull(actionDuration)
| summarize affectedSessions=countIf(actionDuration > ${thresholdNs}), affectedConverted=countIf(actionDuration > ${thresholdNs} and converted > 0), baselineSessions=countIf(actionDuration <= ${thresholdNs}), baselineConverted=countIf(actionDuration <= ${thresholdNs} and converted > 0), affectedInstances=countDistinctExact(if(actionDuration > ${thresholdNs} and isNotNull(instance), instance)), baselineInstances=countDistinctExact(if(actionDuration <= ${thresholdNs} and isNotNull(instance), instance))`;
}

export function buildConversionDrilldownQuery(metric: HeatMetricConfig, dimensions: string, from: string, to: string, interval: string): string | undefined {
  const query = metric.dqlQuery?.trim();
  if (!query || metric.drilldownQuery?.trim()) return undefined;
  const rum = rumConversionParts(query);
  if (rum) {
    const { prefix, denominator, session, numerator, predicate } = rum;
    const { fields, displayName } = conversionDimensions(dimensions);
    const drilldown = `${prefix}| summarize ${denominator}=countDistinctExact(${session}), ${numerator}=countDistinctExact(if(${predicate}, ${session})), by:{${fields.join(", ")}}
| fieldsAdd value=if(${denominator} > 0, toDouble(coalesce(${numerator}, 0)) * 100.0 / toDouble(${denominator}), else:0.0)
| fields displayName=${displayName}, value, numerator=${numerator}, denominator=${denominator}
| sort value asc
| limit 50`;
    return buildDqlHeatQuery({ ...metric, dqlQuery: drilldown }, from, to, interval);
  }
  const match = /^([\s\S]*?)\|\s*makeTimeseries\s+(\w+)\s*=\s*countDistinctExact\s*\(\s*if\s*\(\s*([a-zA-Z_][\w.]*)\s*==\s*("(?:[^"\\]|\\.)*")\s*,\s*([a-zA-Z_][\w.]*)\s*\)\s*\)\s*,\s*(\w+)\s*=\s*countDistinctExact\s*\(\s*if\s*\(\s*([a-zA-Z_][\w.]*)\s*==\s*("(?:[^"\\]|\\.)*")\s*,\s*([a-zA-Z_][\w.]*)\s*\)\s*\)\s*,\s*interval\s*:\s*\$\{interval\}\s*\|\s*fieldsAdd\s+value\s*=\s*([\s\S]+)$/i.exec(query);
  if (!match || match[5] !== match[9] || match[2] === match[6]) return undefined;
  const [, prefix, denominator, denominatorField, denominatorValue, session, numerator, numeratorField, numeratorValue, , expression] = match;
  if (!/^\s*fetch\s+\w+/i.test(prefix) || prefix.split("|").slice(1).some(part => !/^\s*filter\s+/i.test(part))) return undefined;
  const normalizedExpression = expression.replace(/\s+/g, "").toLowerCase();
  const denominatorName = denominator.toLowerCase();
  const numeratorName = numerator.toLowerCase();
  const acceptedConversions = [
    `icollectarray(if(${denominatorName}[]>0,todouble(coalesce(${numeratorName}[],0))/todouble(${denominatorName}[])*100.0,else:0.0))`,
    `icollectarray(if(${denominatorName}[]>0,todouble(coalesce(${numeratorName}[],0))/todouble(${denominatorName}[])*100,else:0))`,
    `icollectarray(if(${denominatorName}[]>0,todouble(coalesce(${numeratorName}[],0))*100.0/todouble(${denominatorName}[]),else:0.0))`,
    `icollectarray(if(${denominatorName}[]>0,todouble(coalesce(${numeratorName}[],0))*100/todouble(${denominatorName}[]),else:0))`,
  ];
  if (!acceptedConversions.includes(normalizedExpression)) return undefined;
  const { fields, displayName } = conversionDimensions(dimensions);
  const drilldown = `${prefix}| summarize ${denominator}=countDistinctExact(if(${denominatorField} == ${denominatorValue}, ${session})), ${numerator}=countDistinctExact(if(${numeratorField} == ${numeratorValue}, ${session})), by:{${fields.join(", ")}}
| fieldsAdd value=if(${denominator} > 0, toDouble(coalesce(${numerator}, 0)) / toDouble(${denominator}) * 100.0, else:0.0)
| fields displayName=${displayName}, value, numerator=${numerator}, denominator=${denominator}
| sort value asc
| limit 50`;
  return buildDqlHeatQuery({ ...metric, dqlQuery: drilldown }, from, to, interval);
}

export function buildConversionAnalysisQueries(metric: HeatMetricConfig, dimensions: string): { historyQuery: string; dimensionQuery: string } | undefined {
  const rum = metric.drilldownQuery?.trim() ? undefined : rumConversionParts(metric.dqlQuery?.trim() ?? "");
  if (!rum) return undefined;
  const { displayName } = conversionDimensions(dimensions);
  const rowFilter = `${rum.prefix}
| fieldsAdd conversionDisplayName=${displayName}
| filter conversionDisplayName == \${row}`;
  const historyQuery = `${rowFilter}
| makeTimeseries sessions=countDistinctExact(${rum.session}), converted=countDistinctExact(if(${rum.predicate}, ${rum.session})), interval:\${interval}
| fieldsAdd value=iCollectArray(if(sessions[] > 0, toDouble(coalesce(converted[], 0)) * 100.0 / toDouble(sessions[]), else:0.0))`;
  const dimensionQuery = `${rowFilter}
| summarize denominator=countDistinctExact(${rum.session}), numerator=countDistinctExact(if(${rum.predicate}, ${rum.session})), by:{country=geo.country.iso_code, os=os.name}`;
  return { historyQuery, dimensionQuery };
}

export function buildDqlDrilldownQuery(metric: HeatMetricConfig, from: string, to: string, interval: string): string | undefined {
  const errorFrontend = getMobileErrorDrilldownFrontend(metric);
  if (errorFrontend) return `timeseries value=sum(dt.frontend.error.count, scalar:true),
  by:{frontend.name, error.type}, filter:frontend.name == ${JSON.stringify(errorFrontend)}, from:${from}, to:${to}
| fields displayName=concat(frontend.name, " / ", coalesce(error.type, "Unknown")), value, frontend.name, error.type
| sort value desc`;
  if (metric.drilldownQuery?.trim()) {
    if ((metric.appScope || metric.appScopeType === "mobile") && !supportsMetricAppFilter(metric.drilldownQuery, metric)) return undefined;
    return buildDqlHeatQuery({ ...metric, dqlQuery: metric.drilldownQuery }, from, to, interval);
  }

  if (!isMobileSessionDrilldown(metric)) return undefined;

  const query = `fetch user.sessions, from:${from}, to:${to}
| filter dt.rum.application.type == "mobile"
| expand frontend.name
| filter isNotNull(frontend.name)
| summarize value=count(), by:{displayName=frontend.name}
| sort value desc
| limit 50`;
  return metric.appScopeType === "mobile" ? applyAppFilter(query, metric) : query;
}

export function buildErrorRateSessionCountQuery(appNames: string[], from: string, to: string, mobile: boolean): string {
  if (!appNames.length || appNames.some(name => !name.trim())) throw new Error("Session counts require at least one application name.");
  return `fetch user.events, from:${from}, to:${to}
| filterOut dt.rum.user_type == "synthetic" OR isNull(dt.rum.user_type)
| filter startsWith(toString(dt.rum.application.entity), "${mobile ? "MOBILE_APPLICATION-" : "APPLICATION-"}")
| filter in(frontend.name, ${[...new Set(appNames)].map(name => JSON.stringify(name)).join(", ")})
| summarize sessions=countDistinctExact(dt.rum.session.id), by:{displayName=frontend.name}`;
}

export function parseErrorRateSessionCounts(records: DqlRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) {
    const raw = record.sessions;
    const count = typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "") ? Number(raw) : NaN;
    if (typeof record.displayName !== "string" || !record.displayName.trim() || !Number.isSafeInteger(count) || count < 0 || counts.has(record.displayName)) {
      throw new Error("Session count query returned invalid or duplicate application rows.");
    }
    counts.set(record.displayName, count);
  }
  return counts;
}

export function buildMobileErrorDetailQuery(frontend: string, errorType: string | null, from: string, to: string, kind: "history" | "dimension" | "impact", interval = "1h"): string {
  const filter = `frontend.name == ${JSON.stringify(frontend)} and ${errorType === null ? "isNull(error.type)" : `error.type == ${JSON.stringify(errorType)}`}`;
  if (kind === "history") return `timeseries value=sum(dt.frontend.error.count, default:0), filter:${filter}, from:${from}, to:${to}, interval:${interval}`;
  const base = `fetch user.events, from:${from}, to:${to}
| filter dt.rum.application.type == "mobile"
| filter ${filter}
| filter characteristics.has_error == true`;
  if (kind === "dimension") return `${base}
| summarize value=count(), by:{country=geo.country.name, os=os.name}
| sort value desc`;
  return `${base}
| summarize events=count(), sessions=countDistinct(dt.rum.session.id), users=countDistinct(dt.rum.instance.id)`;
}

export function mobileSessionHistoryWindow(to: string, nowMs = Date.now()): { from: string; to: string; startMs: number } {
  const endMs = resolveDqlTimeframeEnd(to, nowMs);
  const alignedEnd = Math.floor(Math.min(endMs, nowMs - 2 * 3600000) / 3600000) * 3600000;
  const startMs = alignedEnd - 7 * 86400000;
  return { from: `"${new Date(startMs).toISOString()}"`, to: `"${new Date(alignedEnd).toISOString()}"`, startMs };
}

export function resolveDqlTimeframeEnd(to: string, nowMs = Date.now()): number {
  const relative = /^now\(\)(?:-(\d+)(ms|s|m|h|d|w))?$/.exec(to);
  const units: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
  const endMs = relative
    ? nowMs - (relative[1] ? Number(relative[1]) * units[relative[2]] : 0)
    : Date.parse(to.replace(/^"|"$/g, ""));
  if (!Number.isFinite(endMs)) throw new Error("Cannot determine the selected timeframe end for history.");
  return endMs;
}

export function buildDqlDetailQuery(template: string, row: string, from: string, to: string, interval?: string, metric?: HeatMetricConfig): string {
  const required = interval ? ["row", "from", "to", "interval"] : ["row", "from", "to"];
  for (const name of required) {
    if (!template.includes(`\${${name}}`)) throw new Error(`Detail DQL must include \${${name}}.`);
  }
  if (metric && (metric.appScope || metric.appScopeType === "mobile") && !supportsMetricAppFilter(template, metric)) throw new Error("The detail query requires an application filter.");
  if (interval && isFrontendSessionErrorRateQuery(template)) {
    const rowQuery = template.replace(/\$\{row\}/g, () => JSON.stringify(row));
    if (metric) return buildDqlHeatQuery({ ...metric, dqlQuery: rowQuery }, from, to, interval);
    return expandFrontendRateChunks(rowQuery.replace(/ and \$\{appFilter\}/g, ""), from, to)
      .replace(/\$\{from\}/g, () => from).replace(/\$\{to\}/g, () => to).replace(/\$\{interval\}/g, interval);
  }
  const query = template.replace(/\$\{(row|from|to|interval)\}/g, (_, key: string) => {
    if (key === "row") return JSON.stringify(row);
    if (key === "from") return from;
    if (key === "to") return to;
    if (!interval) throw new Error("The dimension query cannot use ${interval}.");
    return interval;
  });
  if (metric && template === metric.drilldownDimensionQuery && isFrontendSessionErrorRateQuery(metric.dqlQuery)
    && supportsAppFilter(template) && /startsWith\(toString\(dt\.rum\.application\.entity\), "(?:MOBILE_)?APPLICATION-"\)/.test(template)) {
    return metric.appScope ? query.replace(/^(\s*fetch\s+[^\n]*)/i, (_, fetchLine: string) => `${fetchLine}\n| filter frontend.name == ${JSON.stringify(metric.appScope)}`) : query;
  }
  return metric ? applyAppFilter(query, metric) : query.replace(/\$\{appFilter\}/g, "true");
}

function historyTimestampMs(value: unknown): number {
  // The query SDK converts nested timeframe timestamps to Date; raw DQL uses ISO strings.
  return value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
}

export function parseDqlHistory(records: DqlRecord[], startMs: number, endMs: number, bucketMs: number): number[] {
  const expectedCount = Math.round((endMs - startMs) / bucketMs);
  // makeTimeseries on fetch returns 0 records when no data exists in the window — treat as all-gap chunk
  if (records.length === 0) return Array(expectedCount).fill(NaN);
  if (records.length > 1) throw new Error(`[diag] records=${records.length} (expected 1)`);
  const record = records[0];
  const valRaw = record?.value;
  if (!Array.isArray(valRaw)) throw new Error(`[diag] value not array: type=${typeof valRaw}`);
  const tf = record.timeframe;
  if (!tf || typeof tf !== "object" || !("start" in tf) || !("end" in tf)) {
    // timeframe absent (makeTimeseries variant) — accept if count matches
    if (Math.abs(valRaw.length - expectedCount) > 2)
      throw new Error(`[diag] no timeframe and count ${valRaw.length} vs expected ${expectedCount}`);
  } else {
    const actualStart = historyTimestampMs(tf.start);
    const actualEnd = historyTimestampMs(tf.end);
    if (isNaN(actualStart) || isNaN(actualEnd))
      throw new Error(`[diag] timeframe timestamps invalid: start=${tf.start} end=${tf.end}`);
    if (Math.abs(actualStart - startMs) > bucketMs * 2)
      throw new Error(`[diag] start drift ${actualStart - startMs}ms > 2×bucket ${bucketMs}ms`);
    if (Math.abs(actualEnd - endMs) > bucketMs * 2)
      throw new Error(`[diag] end drift ${actualEnd - endMs}ms > 2×bucket ${bucketMs}ms`);
    if (Math.abs(valRaw.length - expectedCount) > 4)
      throw new Error(`[diag] count ${valRaw.length} vs expected ${expectedCount}`);
  }
  const values = (valRaw as unknown[]).map((v: unknown) => typeof v === "number" ? v : NaN);
  const finiteValues = values.filter((v: number) => Number.isFinite(v));
  if (finiteValues.length < 2 || finiteValues.some((v: number) => v < 0))
    throw new Error(`[diag] only ${finiteValues.length} finite non-negative values out of ${values.length}`);
  return values;
}

export interface DqlDimensionSlice {
  name: string;
  value: number;
  avg?: number;
  unit?: string;
  numerator?: number;
  denominator?: number;
}

export function aggregateDqlDimensions(records: Record<string, unknown>[], field: "country" | "os"): DqlDimensionSlice[] {
  const rate = records.some(record => "numerator" in record || "denominator" in record);
  const grouped = new Map<string, { value: number; numerator: number }>();
  const nonNegative = (value: unknown): number | undefined => {
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  };
  for (const record of records) {
    const value = nonNegative(rate ? record.denominator : record.value);
    const numerator = rate ? nonNegative(record.numerator) : 0;
    if (!("country" in record) || !("os" in record)
      || (record.country != null && typeof record.country !== "string")
      || (record.os != null && typeof record.os !== "string")
      || value === undefined || numerator === undefined || (rate && numerator > value)) {
      throw new Error("Dimension query must return country and os with non-negative numeric value, or numeric numerator and denominator with 0 <= numerator <= denominator.");
    }
    const name = typeof record[field] === "string" && record[field] ? record[field] : "Unknown";
    const group = grouped.get(name) ?? { value: 0, numerator: 0 };
    group.value += value;
    group.numerator += numerator;
    if (!Number.isFinite(group.value) || !Number.isFinite(group.numerator)) throw new Error("Dimension totals exceed the supported numeric range.");
    grouped.set(name, group);
  }
  return Array.from(grouped, ([name, group]) => rate
    ? { name, value: group.value, numerator: group.numerator, denominator: group.value, avg: group.value > 0 ? 100 * (group.numerator / group.value) : 0, unit: "%" }
    : { name, value: group.value })
    .filter(slice => !rate || slice.value > 0)
    .sort((a, b) => b.value - a.value);
}

export function dqlHistoryChunks(startMs: number, endMs: number, bucketMs: number, maxBuckets = 1400): { startMs: number; endMs: number }[] {
  const count = (endMs - startMs) / bucketMs;
  if (!Number.isInteger(count) || count < 2 || !Number.isInteger(maxBuckets) || maxBuckets < 1) throw new Error("Invalid history window or interval.");
  const chunks = Math.ceil(count / maxBuckets);
  return Array.from({ length: chunks }, (_, i) => ({
    startMs: startMs + Math.floor(count * i / chunks) * bucketMs,
    endMs: startMs + Math.floor(count * (i + 1) / chunks) * bucketMs,
  }));
}

export function buildMobileSessionDetailQuery(frontend: string, from: string, to: string, kind: "history" | "dimension" | "impact", interval = "1h"): string {
  const base = `fetch user.sessions, from:${from}, to:${to}
| filter dt.rum.application.type == "mobile"
| expand frontend.name
| filter frontend.name == ${JSON.stringify(frontend)}`;
  if (kind === "history") return `${base}
| makeTimeseries value=count(default:0), interval:${interval}, time:start_time, from:toTimestamp(${from}), to:toTimestamp(${to})`;
  if (kind === "dimension") return `${base}
| summarize value=count(), by:{country=geo.country.name, os=os.name}
| sort value desc`;
  return `${base}
| summarize sessions=count(), crashes=countIf(error.has_crash == true), crashCoverage=countIf(isNotNull(error.has_crash)), errors=countIf(error.count > 0), errorCoverage=countIf(isNotNull(error.count))`;
}

export function parseMobileSessionHistory(records: DqlRecord[], startMs?: number): number[] | null {
  if (records.length !== 1 || !Array.isArray(records[0].value)) return null;
  if (startMs !== undefined) {
    const timeframe = records[0].timeframe;
    if (!timeframe || typeof timeframe !== "object" || !("start" in timeframe) || !("end" in timeframe)
      || historyTimestampMs(timeframe.start) !== startMs || historyTimestampMs(timeframe.end) !== startMs + 7 * 86400000
      || records[0].value.length !== 168) return null;
  }
  const values = records[0].value.map((value: unknown) =>
    typeof value === "number" || (typeof value === "string" && value.trim() !== "") ? Number(value) : NaN);
  return values.length >= 2 && values.every((value: number) => Number.isFinite(value) && value >= 0) ? values : null;
}

export function parseDqlDrilldownRecords(records: DqlRecord[]): { displayName: string; value: number; numerator?: number; denominator?: number; frontend?: string; errorType?: string | null; entityId?: string; sessions?: number }[] | null {

  const rows = records.map((record) => {
    const rawValue = record.value;
    const value = typeof rawValue === "number" || (typeof rawValue === "string" && rawValue.trim() !== "")
      ? Number(rawValue)
      : NaN;
    if (typeof record.displayName !== "string" || !record.displayName.trim() || !Number.isFinite(value)) return null;
    const row: { displayName: string; value: number; numerator?: number; denominator?: number; frontend?: string; errorType?: string | null; entityId?: string; sessions?: number } = { displayName: record.displayName, value };
    if (typeof record.entityId === "string") row.entityId = record.entityId;
    if (record.sessions != null) {
      const s = Number(record.sessions);
      if (Number.isFinite(s) && s >= 0) row.sessions = s;
    }
    if ("numerator" in record || "denominator" in record) {
      const numerator = typeof record.numerator === "number" || (typeof record.numerator === "string" && record.numerator.trim() !== "") ? Number(record.numerator) : NaN;
      const denominator = typeof record.denominator === "number" || (typeof record.denominator === "string" && record.denominator.trim() !== "") ? Number(record.denominator) : NaN;
      if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || numerator < 0 || denominator < 0 || numerator > denominator) return null;
      row.numerator = numerator;
      row.denominator = denominator;
    }
    if (typeof record["frontend.name"] === "string" && (typeof record["error.type"] === "string" || record["error.type"] === null)) {
      row.frontend = record["frontend.name"];
      row.errorType = record["error.type"];
    }
    return row;
  });
  if (rows.some((row) => row === null)) return null;
  return rows.filter((row): row is NonNullable<typeof row> => row !== null).sort((a, b) => b.value - a.value);
}

// Extract the DT metric key from a simple timeseries DQL query, e.g. "timeseries val=avg(dt.host.cpu.usage), ..."
function extractMetricKeyFromDql(dqlQuery?: string): string | undefined {
  if (!dqlQuery) return undefined;
  const m = /timeseries\s+\w+\s*=\s*\w+\s*\(\s*`?([\w.]+)`?\s*\)/i.exec(dqlQuery);
  return m ? m[1] : undefined;
}

export function parseDqlHeatResult(records: DqlRecord[] | undefined, metric: HeatMetricConfig): ParsedCustomMetric | null {
  if (!records) return null;
  const isConversion = !metric.drilldownQuery?.trim() && !!rumConversionParts(metric.dqlQuery?.trim() ?? "");
  const fmt = metric.displaySuffix?.trim() ? makeDqlMetricFmt(metric) : makeMetricFmt(isConversion ? "pct" : metric.displayUnit);
  const displayUnit = isConversion ? undefined : metric.displayUnit;
  const effectiveMetricKey = metric.metricKey || extractMetricKeyFromDql(metric.dqlQuery);
  if (records.length === 0) {
    if (isFrontendSessionErrorRateQuery(metric.dqlQuery)) return null;
    // Counter with no events in window — return zero baseline so metric still appears in heat chart.
    return { label: metric.label, timeline: [0, 0], isTraffic: metric.isTraffic, inverted: isInverted(metric), fmt, metricKey: effectiveMetricKey, exploreAppPath: metric.exploreAppPath };
  }
  let timeline: number[];
  let timeframe: ParsedCustomMetric["timeframe"];
  if (records.length === 1) {
    // Single-record timeseries: prefer "value" field, fall back to first array field.
    // This handles queries like `timeseries apdex = avg(...)` where the field isn't named "value".
    const r0 = records[0];
    const arrayField = Array.isArray(r0["value"]) ? "value"
      : Object.keys(r0).find((k) => Array.isArray(r0[k]) && (r0[k] as unknown[]).length > 1);
    if (arrayField) {
      timeline = parseMetricTimeline(arr(r0, arrayField), displayUnit);
      timeframe = heatTimeframe(r0, timeline.length);
    } else {
      // Scalar single-record (e.g. summarize without by:{slot}, field named "apdex" etc.).
      // Find a numeric field ("value" preferred, else first numeric) and use as constant baseline.
      const scalarField = "value" in r0
        ? "value"
        : Object.keys(r0).find((k) => { const v = r0[k]; return typeof v === "number" && isFinite(v as number); });
      if (!scalarField) return null;
      const sv = r0[scalarField];
      const n = typeof sv === "number" && isFinite(sv) ? sv : null;
      if (n === null) return null;
      timeline = [n, n];
    }
  } else {
    // Multi-row records (one per time bucket): prefer "value" field, fall back to first numeric field.
    // This handles queries like `summarize apdex = ..., by: {slot}` where the field isn't named "value".
    const sampleRecord = records[0];
    const valueField = "value" in sampleRecord
      ? "value"
      : Object.keys(sampleRecord).find((k) => { const v = sampleRecord[k]; return typeof v === "number" && isFinite(v); });
    if (!valueField) return null;
    timeline = records.map((r) => { const v = r[valueField]; const n = Number(v); return isFinite(n) ? n : 0; });
  }
  if (timeline.length < 2) return null;
  return { label: metric.label, timeline, isTraffic: metric.isTraffic, inverted: isInverted(metric), fmt, metricKey: effectiveMetricKey, exploreAppPath: metric.exploreAppPath, timeframe };
}

export function makeDqlMetricFmt(metric: HeatMetricConfig): (value: number) => string {
  const suffix = metric.displaySuffix?.trim();
  if (!suffix) return makeMetricFmt(metric.displayUnit);
  if (isFrontendSessionErrorRateQuery(metric.dqlQuery)) {
    const formatter = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4, useGrouping: false });
    return value => formatter.format(value) + suffix;
  }
  return value => (Number.isInteger(value) ? String(value) : parseFloat(value.toFixed(2)).toString()) + suffix;
}

const fmtMs = (v: number) => {
  if (v >= 1000) return `${(v / 1000).toFixed(1)}s`;
  if (v >= 10) return `${Math.round(v)}ms`;
  if (v > 0) return `${v.toFixed(2)}ms`;
  return "0ms";
};

export function makeMetricFmt(unit?: MetricDisplayUnit): (v: number) => string {
  switch (unit) {
    case "ms":      return fmtMs;
    case "ns->ms":
    case "µs->ms":  return fmtMs;
    case "pct":     return (v: number) => `${v.toFixed(2)}%`;
    case "cls":     return (v: number) => parseFloat(v.toFixed(4)).toString();
    default:        return (v: number) => v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1000 ? `${(v / 1000).toFixed(1)}K` : (!Number.isInteger(v) && Math.abs(v) < 100) ? parseFloat(v.toFixed(3)).toString() : Math.round(v).toLocaleString();
  }
}

export function parseMetricTimeline(raw: number[], unit?: MetricDisplayUnit): number[] {
  switch (unit) {
    case "ns->ms": return raw.map((v) => v / 1000000);
    case "µs->ms": return raw.map((v) => v / 1000);
    case "cls":    return raw.map((v) => v * 0.0001);
    default: return raw;  // "ms", "raw", "pct", "count" — value already in correct scale
  }
}

export interface ParsedCustomMetric { label: string; timeline: number[]; isTraffic?: boolean; inverted?: boolean; fmt: (v: number) => string; metricKey?: string; exploreAppPath?: string; timeframe?: { startMs: number; endMs: number } }

function heatTimeframe(record: DqlRecord, length: number): { startMs: number; endMs: number } | undefined {
  const timeframe = record.timeframe;
  if (!timeframe || typeof timeframe !== "object" || !("start" in timeframe) || !("end" in timeframe) || length < 2) return undefined;
  const startMs = historyTimestampMs(timeframe.start);
  const endMs = historyTimestampMs(timeframe.end);
  const interval = (endMs - startMs) / length;
  return Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) && Number.isSafeInteger(interval) && interval > 0
    ? { startMs, endMs }
    : undefined;
}

function isInverted(m: HeatMetricConfig): boolean {
  return m.warningThreshold !== undefined && m.criticalThreshold !== undefined && m.warningThreshold > m.criticalThreshold;
}

export function parseCustomHeat(records: DqlRecord[] | undefined, metrics: HeatMetricConfig[]): ParsedCustomMetric[] {
  const r = records?.[0];
  if (!r) return [];
  const standard = metrics.filter((m) => m.type !== "dql" && !m.dqlQuery?.trim());
  return standard
    .map((m, i) => {
      if (m.type === "ratio" && m.denominatorKey) {
        const numRaw = arr(r, `m${i}_n`);
        const denRaw = arr(r, `m${i}_d`);
        const timeline = numRaw.map((num, j) => {
          const den = denRaw[j] ?? 0;
          return den > 0 ? (num / den) * 100 : 0;
        });
        return { label: m.label, timeline, isTraffic: m.isTraffic, inverted: isInverted(m), fmt: makeMetricFmt("pct"), metricKey: m.metricKey, exploreAppPath: m.exploreAppPath, timeframe: numRaw.length === denRaw.length ? heatTimeframe(r, timeline.length) : undefined };
      }
      return {
        label: m.label,
        timeline: parseMetricTimeline(arr(r, `m${i}`), m.displayUnit),
        isTraffic: m.isTraffic,
        inverted: isInverted(m),
        fmt: makeMetricFmt(m.displayUnit),
        metricKey: m.metricKey,
        exploreAppPath: m.exploreAppPath,
        timeframe: heatTimeframe(r, arr(r, `m${i}`).length),
      };
    })
    .filter((pm) => pm.timeline.length > 1);
}
