import type { HeatMetricConfig } from "./types";
import type { DeepDiveSeries } from "./deepDiveAnalysis";
import type { DeepDiveTarget } from "./deepDiveContext";
import { evaluateSavedWatchpoint } from "./deepDiveEvidence";
import type { Watchpoint, WatchpointBaseline } from "./deepDiveEvidence";

export interface SavedWatchpoint {
  id: string;
  version: 1;
  persona: string;
  primary: HeatMetricConfig;
  indicator: HeatMetricConfig;
  target?: DeepDiveTarget;
  primaryScope: string;
  indicatorScope: string;
  primaryBaseline: WatchpointBaseline;
  indicatorBaseline: WatchpointBaseline;
  threshold: number;
  lookback: number;
  bucketMs: number;
  evaluationStartMs: number;
  validationEndMs: number;
  savedAtMs: number;
  historicalPrecision: number;
  historicalRecall: number;
  historicalLift: number;
}

export interface WatchpointEvaluation {
  status: "holding" | "weakening" | "insufficient";
  startMs: number;
  endMs: number;
  total: number;
  alarms: number;
  spikes: number;
  hits: number;
  possibleWindows: number;
  precision: number | null;
  recall: number | null;
  lift: number | null;
}

export function createSavedWatchpoint(
  persona: string, metrics: HeatMetricConfig[], series: DeepDiveSeries[], primaryIndex: number,
  watchpoint: Watchpoint, target: DeepDiveTarget | undefined, threshold: number, lookback: number,
  bucketMs: number, validationEndMs: number, now: number,
): SavedWatchpoint {
  const primarySeries = series[primaryIndex];
  const indicatorSeries = series[watchpoint.indicatorIndex];
  const primaryMatches = metrics.filter(metric => metric.label === primarySeries?.label);
  const indicatorMatches = metrics.filter(metric => metric.label === indicatorSeries?.label);
  if (!persona || !primarySeries || !indicatorSeries || primaryMatches.length !== 1 || indicatorMatches.length !== 1
    || primaryIndex === watchpoint.indicatorIndex || !Number.isInteger(bucketMs) || bucketMs < 60000
    || bucketMs % 60000 !== 0 || !Number.isInteger(lookback) || lookback < 1
    || !Number.isFinite(threshold) || threshold <= 0 || !Number.isFinite(now) || !Number.isFinite(validationEndMs))
    throw new Error("Cannot save this watchpoint: its metric identity or evaluation settings are ambiguous.");
  return {
    id: crypto.randomUUID(), version: 1, persona,
    primary: { ...primaryMatches[0] }, indicator: { ...indicatorMatches[0] }, target,
    primaryScope: primarySeries.scope, indicatorScope: indicatorSeries.scope,
    primaryBaseline: watchpoint.primaryBaseline, indicatorBaseline: watchpoint.indicatorBaseline,
    threshold, lookback, bucketMs, validationEndMs, savedAtMs: now,
    evaluationStartMs: Math.ceil(Math.max(now, validationEndMs) / bucketMs) * bucketMs,
    historicalPrecision: watchpoint.precision, historicalRecall: watchpoint.recall, historicalLift: watchpoint.lift,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMetric(value: unknown): boolean {
  return isObject(value) && typeof value.label === "string" && typeof value.metricKey === "string"
    && (value.aggregation === "avg" || value.aggregation === "sum");
}

function isBaseline(value: unknown): boolean {
  return isObject(value) && typeof value.mean === "number" && Number.isFinite(value.mean)
    && typeof value.std === "number" && Number.isFinite(value.std) && value.std > 0 && typeof value.inverted === "boolean";
}

function isSavedWatchpoint(value: unknown): value is SavedWatchpoint {
  if (!isObject(value)) return false;
  return value.version === 1 && typeof value.id === "string" && value.id.length > 0
    && typeof value.persona === "string" && isMetric(value.primary) && isMetric(value.indicator)
    && (value.target === undefined || (isObject(value.target) && typeof value.target.label === "string"))
    && typeof value.primaryScope === "string" && typeof value.indicatorScope === "string"
    && isBaseline(value.primaryBaseline) && isBaseline(value.indicatorBaseline)
    && typeof value.threshold === "number" && Number.isFinite(value.threshold) && value.threshold > 0
    && typeof value.lookback === "number" && Number.isInteger(value.lookback) && value.lookback > 0
    && typeof value.bucketMs === "number" && Number.isInteger(value.bucketMs) && value.bucketMs >= 60000 && value.bucketMs % 60000 === 0
    && typeof value.evaluationStartMs === "number" && Number.isFinite(value.evaluationStartMs) && value.evaluationStartMs % value.bucketMs === 0
    && typeof value.savedAtMs === "number" && Number.isFinite(value.savedAtMs)
    && typeof value.validationEndMs === "number" && Number.isFinite(value.validationEndMs)
    && value.evaluationStartMs >= value.savedAtMs && value.evaluationStartMs >= value.validationEndMs
    && typeof value.historicalPrecision === "number" && value.historicalPrecision >= 0 && value.historicalPrecision <= 1
    && typeof value.historicalRecall === "number" && value.historicalRecall >= 0 && value.historicalRecall <= 1
    && typeof value.historicalLift === "number" && Number.isFinite(value.historicalLift) && value.historicalLift > 1;
}

export function parseSavedWatchpoints(raw: string | undefined): SavedWatchpoint[] {
  if (raw === undefined) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every(isSavedWatchpoint)
    || new Set(parsed.map(item => item.id)).size !== parsed.length)
    throw new Error("Saved watchpoints have an unsupported or invalid format; no changes were made.");
  return parsed;
}

export function watchpointRange(item: SavedWatchpoint, now: number): { startMs: number; endMs: number } {
  const endMs = Math.floor(now / item.bucketMs) * item.bucketMs;
  const windowMs = (item.lookback + 1) * item.bucketMs;
  const offset = Math.max(0, Math.ceil((endMs - 30 * 86400000 - item.evaluationStartMs) / windowMs));
  return { startMs: item.evaluationStartMs + offset * windowMs, endMs };
}

export function summarizeWatchpoint(
  item: SavedWatchpoint, primary: DeepDiveSeries, indicator: DeepDiveSeries, startMs: number, endMs: number,
): WatchpointEvaluation {
  if (primary.scope !== item.primaryScope || indicator.scope !== item.indicatorScope)
    throw new Error("The metric scope changed; this watchpoint cannot be compared safely.");
  if ((endMs - startMs) / item.bucketMs !== primary.values.length || primary.values.length !== indicator.values.length)
    throw new Error("Watchpoint histories do not match the requested bucket range.");
  const result = evaluateSavedWatchpoint(primary.values, indicator.values, item.primaryBaseline, item.indicatorBaseline, item.threshold, item.lookback);
  const precision = result.alarms ? result.hits / result.alarms : null;
  const recall = result.spikes ? result.hits / result.spikes : null;
  const lift = precision !== null && result.total && result.spikes ? precision / (result.spikes / result.total) : null;
  const enough = result.total >= 60 && result.alarms >= 10 && result.spikes >= 10 && result.hits >= 5;
  const status = !enough ? "insufficient" : lift !== null && lift > 1 && precision !== null && precision >= item.historicalPrecision * 0.8 ? "holding" : "weakening";
  return { ...result, startMs, endMs, possibleWindows: Math.floor(primary.values.length / (item.lookback + 1)), precision, recall, lift, status };
}
