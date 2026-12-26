import { queryExecutionClient } from "@dynatrace-sdk/client-query";
import type { FilterSegments } from "@dynatrace-sdk/client-query";
import type { HeatMetricConfig } from "../types";
import { DEFAULT_HEAT_METRICS } from "../constants";
import { buildDqlDetailQuery, buildMobileErrorDetailQuery, buildMobileSessionDetailQuery, dqlHistoryChunks, isFrontendSessionErrorRateQuery, parseDqlHistory, parseMetricTimeline, resolveDqlTimeframeEnd } from "../queries";
import { HistoryScanLimitError, isScanLimitNotification, fetchAdaptiveHistoryChunk } from "./HistoryChunkRetry";

export interface DqlDrillContext {
  metric: HeatMetricConfig;
  row: string;
  mobileSession: boolean;
  errorFrontend?: string;
  errorType?: string | null;
  from: string;
  to: string;
}

export function usesMobileSessionRows(ctx: DqlDrillContext): boolean {
  return ctx.mobileSession || DEFAULT_HEAT_METRICS.mobile.some(metric => metric.drilldownQuery === ctx.metric.drilldownQuery);
}

export type DetailQuery = (query: string, requireComplete?: boolean) => Promise<Record<string, unknown>[]>;

function injectNoScanLimit(query: string): string {
  if (/scanLimitGBytes\s*:\s*-?\d+/.test(query)) return query.replace(/scanLimitGBytes\s*:\s*-?\d+/g, "scanLimitGBytes: -1");
  return query.replace(/^(fetch\b[^\n]*)/m, "$1, scanLimitGBytes: -1");
}

export function withNoScanLimit(execute: DetailQuery): DetailQuery {
  return (query) => execute(injectNoScanLimit(query), false);
}

export function createDetailQuery(segments: FilterSegments): DetailQuery {
  const snapshot = segments.map(segment => ({ ...segment, ...(segment.variables ? { variables: segment.variables.map(variable => ({ ...variable, values: [...variable.values] })) } : {}) }));
  return (query, requireComplete) => executeDetailQuery(query, requireComplete, snapshot);
}

const MAX_CONCURRENT_QUERIES = 5;
let activeQueries = 0;
const queryQueue: (() => void)[] = [];

function acquireQuerySlot(): Promise<void> {
  if (activeQueries < MAX_CONCURRENT_QUERIES) { activeQueries++; return Promise.resolve(); }
  return new Promise(resolve => queryQueue.push(resolve));
}

function releaseQuerySlot(): void {
  const next = queryQueue.shift();
  if (next) { next(); } else { activeQueries--; }
}

export async function executeDetailQuery(query: string, requireComplete = false, filterSegments?: FilterSegments): Promise<Record<string, unknown>[]> {
  await acquireQuerySlot();
  try {
    let start: Awaited<ReturnType<typeof queryExecutionClient.queryExecute>> | undefined;
    let delay = 2000;
    for (let attempt = 0; ; attempt++) {
      try {
        start = await queryExecutionClient.queryExecute({ body: { query, requestTimeoutMilliseconds: 30000, ...(filterSegments?.length ? { filterSegments } : {}) } });
        break;
      } catch (err) {
        if (attempt < 3 && err instanceof Error && err.message.includes("BUSY_SCHEDULER_TENANT")) {
          await new Promise(resolve => setTimeout(resolve, delay));
          delay *= 2;
          continue;
        }
        throw err;
      }
    }
    let response = start!;
    const deadline = Date.now() + 180000;
    while (response.state === "RUNNING" || response.state === "NOT_STARTED") {
      if (!start!.requestToken) throw new Error("Query is running but did not return a polling token.");
      if (Date.now() >= deadline) throw new Error("Query timed out while waiting for results.");
      response = await queryExecutionClient.queryPoll({ requestToken: start!.requestToken, requestTimeoutMilliseconds: 10000 });
      if (response.state === "RUNNING" || response.state === "NOT_STARTED") await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (response.state !== "SUCCEEDED" || !response.result) throw new Error(`Query did not succeed (${response.state}).`);
    if (requireComplete) {
      const metadata = response.result.metadata.grail;
      const warnings = metadata?.notifications?.filter(notification => notification.severity === "WARN" || notification.severity === "ERROR"
        || /LIMIT|TRUNCAT|SAMPL|PARTIAL/i.test(notification.notificationType ?? ""));
      if (metadata?.sampled || warnings?.length) {
        const message = `Query completeness could not be established: ${warnings?.map(warning => warning.message ?? warning.notificationType).join("; ") || "sampled result"}`;
        if (!metadata?.sampled && warnings?.length && warnings.every(isScanLimitNotification)) throw new HistoryScanLimitError(message);
        throw new Error(message);
      }
    }
    if (response.result.records.some(record => record === null)) throw new Error("Query returned an invalid record.");
    return response.result.records.filter((record): record is NonNullable<typeof record> => record !== null);
  } finally {
    releaseQuerySlot();
  }
}

export async function getDqlHistory(ctx: DqlDrillContext, days: number, minutes: number, execute: DetailQuery = executeDetailQuery): Promise<{ values: number[]; bucketMs: number; startMs: number; endMs: number }> {
  const bucketMs = minutes * 60000;
  const now = Date.now();
  const selectedEnd = resolveDqlTimeframeEnd(ctx.to, now);
  const delayedEnd = usesMobileSessionRows(ctx) && !isFrontendSessionErrorRateQuery(ctx.metric.dqlQuery) ? Math.min(selectedEnd, now - 2 * 3600000) : selectedEnd;
  const endMs = Math.floor(delayedEnd / bucketMs) * bucketMs;
  const startMs = endMs - days * 86400000;
  const values: number[] = [];
  const maxBuckets = isFrontendSessionErrorRateQuery(ctx.metric.dqlQuery) ? Math.max(1, Math.floor(86400000 / bucketMs)) : 1400;
  const interval = `${minutes}m`;
  const buildChunkQuery = (sub: { startMs: number; endMs: number }): string | undefined => {
    const f = JSON.stringify(new Date(sub.startMs).toISOString());
    const t = JSON.stringify(new Date(sub.endMs).toISOString());
    return ctx.mobileSession
      ? buildMobileSessionDetailQuery(ctx.row, f, t, "history", interval)
      : ctx.errorFrontend && ctx.errorType !== undefined
        ? buildMobileErrorDetailQuery(ctx.errorFrontend, ctx.errorType, f, t, "history", interval)
        : ctx.metric.drilldownHistoryQuery?.trim()
          ? buildDqlDetailQuery(ctx.metric.drilldownHistoryQuery, ctx.row, f, t, interval, ctx.metric)
          : undefined;
  };
  for (const { startMs: chunkStart, endMs: chunkEnd } of dqlHistoryChunks(startMs, endMs, bucketMs, maxBuckets)) {
    const subResults = await fetchAdaptiveHistoryChunk(
      { startMs: chunkStart, endMs: chunkEnd },
      bucketMs,
      async (sub) => {
        const q = buildChunkQuery(sub);
        if (!q) throw new Error("Configure a per-row history DQL query in metric settings.");
        return parseDqlHistory(await execute(q), sub.startMs, sub.endMs, bucketMs);
      },
      () => true
    );
    values.push(...subResults.flat());
  }
  return { values: parseMetricTimeline(values, ctx.metric.displayUnit), bucketMs, startMs, endMs };
}

export async function getDqlDimensions(ctx: DqlDrillContext, execute: DetailQuery = executeDetailQuery): Promise<Record<string, unknown>[]> {
  const query = ctx.mobileSession
    ? buildMobileSessionDetailQuery(ctx.row, ctx.from, ctx.to, "dimension")
    : ctx.errorFrontend && ctx.errorType !== undefined
      ? buildMobileErrorDetailQuery(ctx.errorFrontend, ctx.errorType, ctx.from, ctx.to, "dimension")
      : ctx.metric.drilldownDimensionQuery?.trim()
        ? buildDqlDetailQuery(ctx.metric.drilldownDimensionQuery, ctx.row, ctx.from, ctx.to, undefined, ctx.metric)
        : undefined;
  if (!query) throw new Error("Configure a per-row dimension DQL query in metric settings.");
  return execute(query);
}
