import type { HeatMetricConfig } from "../types";
import { buildDqlDetailQuery, buildDqlHeatQuery, buildFrontendHistoryQuery, dqlHistoryChunks, followTheRedDimensions, isFrontendSessionErrorRateQuery } from "../queries";
import { executeDetailQuery } from "./DqlDrillData";
import type { DetailQuery } from "./DqlDrillData";
import { parseDeepDiveChunk } from "../deepDiveAnalysis";
import type { DeepDiveSeries } from "../deepDiveAnalysis";
import { isCountMetric, parseRelatedEntities, parseRetainedProblems, problemOverlapQuery, supportsProblemIdentity, topologyQuery } from "../deepDiveContext";
import type { ContextEvidence, DeepDiveTarget, RelatedEntity, RetainedProblem } from "../deepDiveContext";
import { fetchAdaptiveHistoryChunk } from "./HistoryChunkRetry";
export type { DeepDiveTarget } from "../deepDiveContext";

export function metricEntityField(key: string, legacyField?: string): string | undefined {
  if (key.startsWith("dt.frontend.") || key.startsWith("dt.rum.")) return "dt.smartscape.frontend";
  if (key.startsWith("dt.service.") || key.startsWith("dt.database_service.") || key.startsWith("dt.db.")) return legacyField === "dt.entity.service" ? legacyField : "dt.smartscape.service";
  if (key.startsWith("dt.host.") || key.startsWith("dt.process.")) return legacyField === "dt.entity.host" ? legacyField : "dt.smartscape.host";
  if (key.startsWith("dt.network.")) return "dt.entity.custom_device";
  if (key.startsWith("dt.kubernetes.") || key.startsWith("dt.k8s.")) return legacyField === "dt.entity.cloud_application_namespace" ? legacyField : "dt.smartscape.k8s_namespace";
  return undefined;
}

function historyQuery(metric: HeatMetricConfig, target: DeepDiveTarget | undefined, from: string, to: string, interval: string): { query: string; scope: string } {
  const custom = metric.type === "dql" || Boolean(metric.dqlQuery?.trim());
  if (custom && target?.row && target.dimensions && metric.dimensionConfig?.dimensions === target.dimensions && metric.drilldownHistoryQuery?.trim()) {
    return { query: buildDqlDetailQuery(metric.drilldownHistoryQuery, target.row, from, to, interval, metric), scope: `Configured row: ${target.label} (identity and filtering depend on the configured query)` };
  }
  const field = metricEntityField(metric.metricKey, target?.entityField ?? target?.dimensionSource);
  const scoped = Boolean(target?.entityId && target.entityField && field === target.entityField);
  const simpleDql = custom && metric.dqlQuery?.trim() === `timeseries value=${metric.aggregation}(${metric.metricKey}), interval:\${interval}, from:\${from}, to:\${to}`;
  if (custom && !simpleDql) {
    return { query: buildDqlHeatQuery(metric, from, to, interval), scope: "Persona-wide (entity history unavailable)" };
  }
  const dimensionScoped = target?.dimensionField && target.dimensionValue !== undefined && target.dimensionSource === field;
  if (dimensionScoped && field === "dt.smartscape.frontend") {
    return {
      query: buildFrontendHistoryQuery(metric.metricKey, metric.label, target.dimensionField!, target.dimensionValue!, from, to, interval, metric.appScope),
      scope: `Dimension: ${target.dimensionField} = ${target.dimensionValue}`,
    };
  }
  if (!/^[\w.]+$/.test(metric.metricKey) || (metric.denominatorKey && !/^[\w.]+$/.test(metric.denominatorKey)))
    throw new Error(`Invalid metric key for ${metric.label}.`);
  const agg = metric.aggregation;
  const ratio = metric.type === "ratio" && metric.denominatorKey;
  const aggregation = ratio
    ? `numerator=${agg}(${metric.metricKey}), denominator=${agg}(${metric.denominatorKey})`
    : `value=${agg}(${metric.metricKey})`;
  const dimension = dimensionScoped ? (field?.startsWith("dt.entity.") && target.dimensionField === field ? field : followTheRedDimensions(target.dimensionField, [])[0]) : undefined;
  const queryField = dimension ?? (scoped ? field : undefined);
  const queryValue = dimension ? target?.dimensionValue : target?.entityId;
  const query = [
    `timeseries ${aggregation}, from:${from}, to:${to}, interval:${interval}${metric.appScope ? `, filter:frontend.name == ${JSON.stringify(metric.appScope)}` : ""}${queryField ? `, by:{${queryField}}` : ""}`,
    ...(queryField ? [`| filter toString(${queryField}) == ${JSON.stringify(queryValue)}`] : []),
    ...(ratio ? ["| fieldsAdd value=if(denominator[] > 0, numerator[] * 100.0 / denominator[])"] : []),
  ].join("\n");
  return { query, scope: dimension ? `Dimension: ${dimension} = ${queryValue}` : scoped ? `Entity: ${target?.label}${target?.page ? " (application-level; page not filtered)" : ""}` : "Persona-wide (entity history unavailable)" };
}

async function withConcurrency<T>(tasks: (() => Promise<T>)[], maxConcurrent: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let index = 0;
  async function worker() {
    while (index < tasks.length) {
      const i = index++;
      results[i] = await tasks[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(maxConcurrent, tasks.length) }, worker));
  return results;
}

async function retryBusy<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
  let delay = 2000;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt < maxRetries && err instanceof Error && err.message.includes("BUSY_SCHEDULER_TENANT")) {
        await new Promise(resolve => setTimeout(resolve, delay));
        delay *= 2;
        continue;
      }
      throw err;
    }
  }
  throw new Error("unreachable");
}

export async function fetchDeepDiveSeries(
  metrics: HeatMetricConfig[], target: DeepDiveTarget | undefined, endMs: number, bucketMs: number, analysisDays: number = 30, execute: DetailQuery = executeDetailQuery,
): Promise<{ series: DeepDiveSeries[]; errors: string[]; startMs: number }> {
  const startMs = endMs - analysisDays * 86400000;
  return fetchDeepDiveSeriesRange(metrics, target, startMs, endMs, bucketMs, false, 1400, undefined, false, execute);
}

export async function fetchDeepDiveSeriesRange(
  metrics: HeatMetricConfig[], target: DeepDiveTarget | undefined, startMs: number, endMs: number, bucketMs: number, serialChunks = false, maxBuckets = 1400,
  shouldContinue: () => boolean = () => true, adaptiveScanLimit = false, execute: DetailQuery = executeDetailQuery,
): Promise<{ series: DeepDiveSeries[]; errors: string[]; startMs: number }> {
  const chunks = dqlHistoryChunks(startMs, endMs, bucketMs, maxBuckets);
  const results = await withConcurrency(metrics.map(metric => async () => {
    try {
      const values: (number | null)[] = [];
      let scope = "";
      const fetchChunk = async (chunk: (typeof chunks)[number]) => {
        if (!shouldContinue()) throw new Error("History request canceled.");
        const from = JSON.stringify(new Date(chunk.startMs).toISOString());
        const to = JSON.stringify(new Date(chunk.endMs).toISOString());
        const built = historyQuery(metric, target, from, to, `${bucketMs / 60000}m`);
        const records = await retryBusy(() => execute(built.query, true));
        return { records, scope: built.scope, chunk };
      };
      const rateHistory = isFrontendSessionErrorRateQuery(metric.dqlQuery);
      const metricChunks = rateHistory
        ? dqlHistoryChunks(startMs, endMs, bucketMs, Math.max(1, Math.floor(86400000 / bucketMs)))
        : chunks;
      const chunkResults: Awaited<ReturnType<typeof fetchChunk>>[] = [];
      if (serialChunks || rateHistory) {
        for (const chunk of metricChunks) {
          if (adaptiveScanLimit) chunkResults.push(...await fetchAdaptiveHistoryChunk(chunk, bucketMs, fetchChunk, shouldContinue));
          else chunkResults.push(await fetchChunk(chunk));
        }
      } else {
        chunkResults.push(...await Promise.all(metricChunks.map(fetchChunk)));
      }

      // Merge results in order and preserve scope
      for (const { records, scope: chunkScope, chunk } of chunkResults) {
        if (!scope) scope = chunkScope;
        values.push(...parseDeepDiveChunk(records, chunk.startMs, chunk.endMs, bucketMs));
      }

      return {
        series: {
          label: metric.label, values, scope, isTraffic: metric.isTraffic,
          inverted: metric.warningThreshold !== undefined && metric.criticalThreshold !== undefined && metric.warningThreshold > metric.criticalThreshold,
        } satisfies DeepDiveSeries,
      };
    } catch (error) {
      return { error: `${metric.label}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }), 3);
  return {
    series: results.flatMap(result => result.series ? [result.series] : []),
    errors: results.flatMap(result => result.error ? [result.error] : []),
    startMs,
  };
}

export interface DeepDiveContext {
  topology: ContextEvidence<RelatedEntity[]>;
  problems: ContextEvidence<RetainedProblem[]>;
  impact: ContextEvidence<DeepDiveSeries[]>;
  impactErrors: string[];
  topologyStartMs: number;
  topologyEndMs: number;
}

async function optionalEvidence<T>(load: () => Promise<T>): Promise<ContextEvidence<T>> {
  try {
    return { status: "available", data: await load() };
  } catch (error) {
    return { status: "error", reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function fetchDeepDiveContext(
  metrics: HeatMetricConfig[], series: DeepDiveSeries[], target: DeepDiveTarget | undefined,
  startMs: number, endMs: number, bucketMs: number, currentIndex: number, execute: DetailQuery = executeDetailQuery,
): Promise<DeepDiveContext> {
  const topologyStartMs = startMs + currentIndex * bucketMs;
  const topologyEndMs = topologyStartMs + bucketMs;
  const entityId = target?.entityId;
  const missingIdentity = "No verified entity ID is available. Display names and configured row labels are not treated as entity identities.";
  const impactErrors: string[] = [];
  const legacyIdentity = (target?.entityField ?? target?.dimensionSource)?.startsWith("dt.entity.") === true;
  const topology = entityId && !legacyIdentity && currentIndex >= 0 && topologyEndMs <= endMs
    ? optionalEvidence(async () => parseRelatedEntities(await execute(topologyQuery(entityId, topologyStartMs, topologyEndMs), true)))
    : Promise.resolve<ContextEvidence<RelatedEntity[]>>({ status: "unavailable", reason: !entityId ? missingIdentity : legacyIdentity ? "Smartscape topology requires a Smartscape identity; this row has a classic entity ID." : "The selected bucket is outside the history window." });
  const problems = supportsProblemIdentity(target)
    ? optionalEvidence(async () => parseRetainedProblems(await execute(problemOverlapQuery(target.entityId, startMs, endMs, Date.now(), (target.entityField ?? target.dimensionSource)?.startsWith("dt.smartscape.") === true), true), endMs))
    : Promise.resolve<ContextEvidence<RetainedProblem[]>>({ status: "unavailable", reason: "Problem matching requires an entity ID from the selected row; no identity is inferred from a display name." });
  const impact = optionalEvidence(async () => {
    const counts = series.filter(item => item.scope.startsWith("Entity:") && metrics.some(metric => metric.label === item.label && isCountMetric(metric)));
    if ((target?.entityField === "dt.smartscape.service" || target?.entityField === "dt.entity.service") && entityId) {
      const serviceMetrics: HeatMetricConfig[] = [
        { label: "Service failed requests", metricKey: "dt.service.request.failure_count", aggregation: "sum", displayUnit: "count" },
        { label: "Service requests", metricKey: "dt.service.request.count", aggregation: "sum", displayUnit: "count", isTraffic: true },
      ];
      const additional = serviceMetrics.filter(metric => !metrics.some(existing => isCountMetric(existing) && existing.metricKey === metric.metricKey
        && counts.some(item => item.label === existing.label)));
      if (additional.length) {
        const history = await fetchDeepDiveSeries(additional, target, endMs, bucketMs, 30, execute);
        impactErrors.push(...history.errors);
        counts.push(...history.series.filter(item => item.scope.startsWith("Entity:")));
      }
    }
    if (counts.some(item => item.values.some(value => value !== null && value < 0)))
      throw new Error("A count history contains negative values; measured exposure is unavailable.");
    return counts;
  });
  const [topologyResult, problemResult, impactResult] = await Promise.all([topology, problems, impact]);
  return {
    topology: topologyResult, problems: problemResult,
    impact: impactResult.status === "available" && !impactResult.data.length
      ? impactErrors.length
        ? { status: "error", reason: impactErrors.join("; ") }
        : { status: "unavailable", reason: "No supported entity-scoped additive count metric is available. Duration, rates, CPU percentages and resource usage are not converted into affected users, failed requests or money." }
      : impactResult,
    impactErrors, topologyStartMs, topologyEndMs,
  };
}
