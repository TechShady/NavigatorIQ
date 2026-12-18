import type { HeatMetricConfig } from "../types";
import type { DeepDiveTarget } from "../deepDiveContext";
import { parseDeepDiveChunk } from "../deepDiveAnalysis";
import { buildDqlDetailQuery, buildMobileErrorDetailQuery, buildMobileSessionDetailQuery, dqlHistoryChunks, frontendDimensionExpression } from "../queries";
import { executeDetailQuery } from "./DqlDrillData";
import type { DetailQuery } from "./DqlDrillData";
import { fetchDeepDiveSeriesRange } from "./DeepDiveData";
import { databaseRowFilter, isBuiltInRowQuery } from "../constants";
import { fetchAdaptiveHistoryChunk } from "./HistoryChunkRetry";

const HOST_TRAFFIC_METRIC = "dt.host.net.nic.bytes_rx";

export interface SimulationContext {
  metric: HeatMetricConfig;
  target: DeepDiveTarget;
  mobileSession?: boolean;
  errorFrontend?: string;
  errorType?: string | null;
}

export interface SimulationHistory {
  traffic: (number | null)[];
  values: (number | null)[];
  trafficLabel: string;
  startMs: number;
  endMs: number;
  unit: string;
}

export function automaticTraffic(context: SimulationContext): string | undefined {
  const { metric, target } = context;
  if (target.row && isBuiltInRowQuery(metric, "dba") && metric.dimensionConfig?.dimensions === target.dimensions)
    return "Distinct observed database traces per hour (traffic proxy)";
  if (context.mobileSession && target.row && metric.label !== "Sessions") return "Mobile session starts per hour";
  if (target.dimensionSource === "dt.smartscape.frontend" && target.dimensionField && target.dimensionValue !== undefined
    && metric.metricKey !== "dt.frontend.user_action.count") return "Real-user events per hour (traffic proxy)";
  if ((target.entityField === "dt.smartscape.service" || target.entityField === "dt.entity.service") && metric.metricKey.startsWith("dt.service.")
    && metric.metricKey !== "dt.service.request.count") return "Service requests per hour";
  if ((target.entityField === "dt.smartscape.host" || target.entityField === "dt.entity.host") && /^(dt\.host\.|dt\.process\.)/.test(metric.metricKey)
    && metric.metricKey !== "dt.host.net.bytes_rx" && metric.metricKey !== HOST_TRAFFIC_METRIC) return "Host NIC received bytes per hour (network proxy)";
  return undefined;
}

export async function fetchSimulationHistory(context: SimulationContext, days: 30 | 60 | 90, trafficTemplate?: string, isCurrent: () => boolean = () => true, execute: DetailQuery = executeDetailQuery): Promise<SimulationHistory> {
  const { metric, target } = context;
  const intervalMs = 3600000;
  const endMs = Math.floor((Date.now() - (context.mobileSession ? 2 * intervalMs : 0)) / intervalMs) * intervalMs;
  const startMs = endMs - days * 86400000;
  const row = target.row ?? target.dimensionValue ?? target.entityId;
  if (!row) throw new Error("The selected row has no usable identity for simulation.");
  const defaultLabel = automaticTraffic(context);
  if (!trafficTemplate?.trim() && !defaultLabel) throw new Error("Configure a row-scoped traffic history query to simulate this metric.");

  const custom = metric.type === "dql" || Boolean(metric.dqlQuery?.trim());
  if (custom && !metric.drilldownHistoryQuery?.trim() && context.errorType === undefined)
    throw new Error("Configure a per-row metric history query before simulating this metric.");
  const frontend = target.dimensionSource === "dt.smartscape.frontend" && Boolean(target.dimensionField);
  const maxBuckets = frontend || isBuiltInRowQuery(metric, "dba") ? 24 : 1400;
  let stopped = false;
  const shouldContinue = () => !stopped && isCurrent();
  const fetchChunks = async (buildQuery: (from: string, to: string) => string): Promise<(number | null)[]> => {
    const values: (number | null)[] = [];
    for (const chunk of dqlHistoryChunks(startMs, endMs, intervalMs, maxBuckets)) {
      const results = await fetchAdaptiveHistoryChunk(chunk, intervalMs, async window => {
        const from = JSON.stringify(new Date(window.startMs).toISOString());
        const to = JSON.stringify(new Date(window.endMs).toISOString());
        return parseDeepDiveChunk(await execute(buildQuery(from, to), true), window.startMs, window.endMs, intervalMs);
      }, shouldContinue);
      for (const result of results) values.push(...result);
    }
    return values;
  };
  const fetchMetric = async () => {
    let values: (number | null)[];
    let frontendMetric = false;
    if (context.errorFrontend && context.errorType !== undefined) {
      const frontend = context.errorFrontend;
      const errorType = context.errorType;
      values = await fetchChunks((from, to) => buildMobileErrorDetailQuery(frontend, errorType, from, to, "history", "1h"));
    } else {
      const result = await fetchDeepDiveSeriesRange([metric], target, startMs, endMs, intervalMs, true, maxBuckets, shouldContinue, true, execute);
      if (result.errors.length) throw new Error(result.errors.join(" "));
      const series = result.series[0];
      if (!series || series.scope.startsWith("Persona-wide")) throw new Error("A row-scoped metric history is required; environment-wide history cannot be used.");
      values = series.values;
      frontendMetric = target.dimensionSource === "dt.smartscape.frontend" && !custom;
    }
    const scale = frontendMetric ? 1 : metric.displayUnit === "ns->ms" ? 1e-6 : metric.displayUnit === "µs->ms" ? 1e-3 : metric.displayUnit === "cls" ? 0.0001 : 1;
    return values.map(value => value === null ? null : value * scale);
  };
  const fetchTraffic = async () => {
    if (trafficTemplate?.trim()) return fetchChunks((from, to) => buildDqlDetailQuery(trafficTemplate, row, from, to, "1h", metric));
    if (context.mobileSession) return fetchChunks((from, to) => buildMobileSessionDetailQuery(row, from, to, "history", "1h"));
    if (isBuiltInRowQuery(metric, "dba") && metric.dimensionConfig?.dimensions === target.dimensions)
      return fetchChunks((from, to) => `fetch spans, from:${from}, to:${to}
| filter ${databaseRowFilter(row)} and isNotNull(trace.id)
| makeTimeseries value=countDistinctExact(trace.id), interval:1h, time:start_time, from:toTimestamp(${from}), to:toTimestamp(${to})
| fieldsAdd value=toDouble(value[])`);
    if (target.dimensionSource === "dt.smartscape.frontend" && target.dimensionField && target.dimensionValue !== undefined) {
      const field = target.dimensionField;
      const expression = frontendDimensionExpression(field);
      return fetchChunks((from, to) => [
        `fetch user.events, from:${from}, to:${to}, samplingRatio: 1, scanLimitGBytes: 500`,
        ...(metric.appScope ? [`| filter frontend.name == ${JSON.stringify(metric.appScope)}`] : []),
        '| filterOut dt.rum.user_type == "synthetic" OR isNull(dt.rum.user_type)',
        `| filter isNotNull(${field}) and toString(${expression}) == ${JSON.stringify(target.dimensionValue)}`,
        `| makeTimeseries value=count(), from:toTimestamp(${from}), to:toTimestamp(${to}), interval:1h`,
      ].join("\n"));
    }
    const trafficMetric: HeatMetricConfig = target.entityField === "dt.smartscape.service" || target.entityField === "dt.entity.service"
      ? { label: "Service requests", metricKey: "dt.service.request.count", aggregation: "sum" }
      : { label: "Host NIC received bytes", metricKey: HOST_TRAFFIC_METRIC, aggregation: "sum" };
    const result = await fetchDeepDiveSeriesRange([trafficMetric], target, startMs, endMs, intervalMs, true, 1400, shouldContinue, true, execute);
    if (result.errors.length) throw new Error(result.errors.join(" "));
    const series = result.series[0];
    if (!series || series.scope.startsWith("Persona-wide")) throw new Error("A matching row-scoped traffic history is required.");
    return series.values;
  };
  const stopOnError = async <T,>(load: () => Promise<T>): Promise<T> => {
    try { return await load(); }
    catch (error) { stopped = true; throw error; }
  };
  const [values, traffic] = await Promise.all([stopOnError(fetchMetric), stopOnError(fetchTraffic)]);
  return { traffic, values, trafficLabel: trafficTemplate?.trim() ? "Custom traffic units per hour" : defaultLabel!, startMs, endMs,
    unit: metric.displaySuffix?.trim() || (metric.displayUnit === "pct" ? "%" : metric.displayUnit === "ms" || metric.displayUnit === "ns->ms" || metric.displayUnit === "µs->ms" ? "ms" : "") };
}
