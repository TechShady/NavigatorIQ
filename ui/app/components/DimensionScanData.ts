import type { HeatMetricConfig } from "../types";
import { analyzeAllBucketPatterns, analyzeDeepDive, parseDeepDiveChunk, spikeEpisodes } from "../deepDiveAnalysis";
import type { DeepDiveAnalysis, DeepDiveSeries } from "../deepDiveAnalysis";
import { validateWatchpoint } from "../deepDiveEvidence";
import { buildDqlDrilldownQuery, buildEntityBreakdownQuery, buildFrontendAffectedHistoryQuery, buildFrontendBreakdownQuery, buildFrontendGroupedHistoryQuery, dimensionMetricKey, dqlHistoryChunks, followTheRedDimensions, parseDqlDrilldownRecords, parseMetricTimeline } from "../queries";
import { executeDetailQuery } from "./DqlDrillData";
import type { DetailQuery } from "./DqlDrillData";
import { fetchDeepDiveSeries, metricEntityField } from "./DeepDiveData";
import type { DeepDiveTarget } from "./DeepDiveData";

const LIMIT = 25;

export interface DimensionCandidate {
  name: string;
  target: DeepDiveTarget;
  series?: DeepDiveSeries;
  analysis?: DeepDiveAnalysis;
  warning?: { timeline: (boolean | null)[]; valid: number; elevated: number; episodes: number; longestEpisode: number };
  error?: string;
}

interface AffectedSlice {
  name: string;
  unclassified: boolean;
  hot: number;
  normal: number;
}

export interface AffectedBreakdown {
  label: string;
  slices?: AffectedSlice[];
  hotTotal?: number;
  normalTotal?: number;
  hotAffected?: number;
  normalAffected?: number;
  error?: string;
}

export interface DimensionGroup {
  metric: HeatMetricConfig;
  field: string;
  source?: string;
  custom: boolean;
  candidates: DimensionCandidate[];
  truncated: boolean;
  error?: string;
  detailed?: {
    name: string;
    series: DeepDiveSeries[];
    errors: string[];
    breakdowns: AffectedBreakdown[];
    basis: "risk" | "warning";
  };
}

export interface DimensionScanResult {
  groups: DimensionGroup[];
  excluded: string[];
  startMs: number;
  endMs: number;
}

function isCustom(metric: HeatMetricConfig): boolean {
  return Boolean(metric.type === "dql" || metric.dqlQuery?.trim());
}

function isSimpleMetric(metric: HeatMetricConfig): boolean {
  return !isCustom(metric) || metric.dqlQuery?.trim() === `timeseries value=${metric.aggregation}(${metric.metricKey}), interval:\${interval}, from:\${from}, to:\${to}`;
}

function numeric(value: unknown): number {
  if (typeof value !== "number" && (typeof value !== "string" || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())))
    throw new Error("Candidate query returned an invalid numeric value.");
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error("Candidate query returned an invalid numeric value.");
  return parsed;
}

export function warningHistory(metric: HeatMetricConfig, source: string | undefined, custom: boolean, series: DeepDiveSeries): DimensionCandidate["warning"] {
  if (custom || metric.thresholdBucketHours || !Number.isFinite(metric.warningThreshold)) return undefined;
  let convert = (value: number) => parseMetricTimeline([value], metric.displayUnit)[0];
  if (source === "dt.smartscape.frontend") {
    if (metric.metricKey === "dt.frontend.user_action.duration" || metric.metricKey === "dt.rum.useraction.duration") {
      if (metric.displayUnit !== "ms") return undefined;
      // The existing frontend history uses nanoseconds / 10,000,000; warning thresholds are in milliseconds.
      convert = value => value * 10;
    } else if (metric.displayUnit === "µs->ms" || metric.displayUnit === "cls" || metric.displayUnit === "count" || metric.displayUnit === "pct") {
      convert = value => value;
    } else return undefined;
  } else if (metric.type === "ratio") {
    convert = value => value;
  }
  const inverted = metric.criticalThreshold !== undefined && metric.warningThreshold! > metric.criticalThreshold;
  const timeline = series.values.map(value => value === null || !Number.isFinite(value)
    ? null : inverted ? convert(value) <= metric.warningThreshold! : convert(value) >= metric.warningThreshold!);
  const episodes = spikeEpisodes(timeline, timeline.map(value => value === null ? null : Number(value)));
  return {
    timeline, valid: timeline.filter(value => value !== null).length, elevated: timeline.filter(value => value === true).length,
    episodes: episodes.length, longestEpisode: Math.max(0, ...episodes.map(episode => episode.end - episode.start)),
  };
}

export function selectDimensionCandidates(records: Record<string, unknown>[], custom: boolean): { name: string; value: string }[] {
  if (custom) {
    const parsed = parseDqlDrilldownRecords(records);
    if (!parsed) throw new Error("Configured row query must return displayName and numeric value.");
    if (new Set(parsed.map(row => row.displayName)).size !== parsed.length) throw new Error("Configured row query returned duplicate names.");
    return records.map(record => ({ name: String(record.displayName), value: String(record.displayName) }));
  }
  const rows = records.map(record => {
    if (typeof record.displayName !== "string" || typeof record.dimensionValue !== "string" || !record.dimensionValue)
      throw new Error("Dimension query returned an invalid row identity.");
    numeric(record.avg);
    return { name: record.displayName, value: record.dimensionValue };
  });
  if (new Set(rows.map(row => row.value)).size !== rows.length) throw new Error("Dimension query returned duplicate values.");
  return rows;
}

function discoveryQuery(metric: HeatMetricConfig, field: string, source: string | undefined, custom: boolean, startMs: number, endMs: number, bucketMs: number): string {
  const from = JSON.stringify(new Date(startMs).toISOString());
  const to = JSON.stringify(new Date(endMs).toISOString());
  const inverted = metric.warningThreshold !== undefined && metric.criticalThreshold !== undefined && metric.warningThreshold > metric.criticalThreshold;
  if (custom) {
    const query = buildDqlDrilldownQuery(metric, from, to, `${bucketMs / 60000}m`);
    if (!query || !metric.drilldownHistoryQuery?.trim()) throw new Error("A configured row query and row history query are required.");
    return `${query}\n| sort value ${inverted ? "asc" : "desc"}, displayName asc\n| limit ${LIMIT + 1}`;
  }
  const query = source === "dt.smartscape.frontend"
    ? buildFrontendBreakdownQuery(metric.metricKey, metric.label, field, from, to, metric.appScope)
    : buildEntityBreakdownQuery(metric.metricKey, source ?? field, from, to, 1, field, metric);
  const tie = source === "dt.smartscape.frontend" ? "displayName" : "__candidate";
  const sort = `${source === "dt.smartscape.frontend" ? "" : `| fieldsAdd __candidate=toString(${field})\n`}| sort avg ${inverted ? "asc" : "desc"}, ${tie} asc`;
  return query.replace("| sort avg desc", sort).replace("| limit 10", `| limit ${LIMIT + 1}`);
}

function countArray(record: Record<string, unknown>, key: string, startMs: number, endMs: number, bucketMs: number): number[] {
  if (!Array.isArray(record[key])) throw new Error("Affected-event query returned an invalid count array.");
  const values = record[key].map(value => {
    const parsed = numeric(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error("Affected-event counts must be non-negative integers.");
    return parsed;
  });
  const parsed = parseDeepDiveChunk([{ timeframe: record.timeframe, value: values }], startMs, endMs, bucketMs);
  if (parsed.some(value => value === null)) throw new Error("Affected-event history has missing buckets.");
  return values;
}

export async function fetchGroupedDimensionHistory(group: DimensionGroup, startMs: number, endMs: number, bucketMs: number, active: () => boolean, execute: DetailQuery = executeDetailQuery): Promise<DeepDiveSeries[]> {
  const { metric, field, source, candidates } = group;
  const values = candidates.map(candidate => candidate.target.dimensionValue!);
  const histories = values.map((): (number | null)[] => []);
  if (!values.length) return [];
  for (const chunk of dqlHistoryChunks(startMs, endMs, bucketMs)) {
    if (!active()) throw new Error("Dimension scan cancelled.");
    const from = JSON.stringify(new Date(chunk.startMs).toISOString());
    const to = JSON.stringify(new Date(chunk.endMs).toISOString());
    const interval = `${bucketMs / 60000}m`;
    const ratio = metric.type === "ratio";
    if (ratio && !metric.denominatorKey) throw new Error("A denominator metric is required for ratio history.");
    const aggregation = ratio
      ? `numerator=${metric.aggregation}(${dimensionMetricKey(metric.metricKey)}), denominator=${metric.aggregation}(${dimensionMetricKey(metric.denominatorKey!)})`
      : `value=${metric.aggregation}(${dimensionMetricKey(metric.metricKey)})`;
    const query = source === "dt.smartscape.frontend"
      ? buildFrontendGroupedHistoryQuery(metric.metricKey, metric.label, field, values, from, to, interval, metric.appScope)
      : [
        `timeseries ${aggregation}, from:${from}, to:${to}, interval:${interval}, by:{${field}}`,
        `| filter in(toString(${field}), array(${values.map(value => JSON.stringify(value)).join(", ")}))`,
        ...(ratio ? ["| fieldsAdd value=if(denominator[] > 0, numerator[] * 100.0 / denominator[])"] : []),
        `| fields dimensionValue=toString(${field}), timeframe, value`,
      ].join("\n");
    const records = await execute(query, true);
    const rows = new Map<string, Record<string, unknown>>();
    for (const record of records) {
      if (typeof record.dimensionValue !== "string" || !values.includes(record.dimensionValue) || rows.has(record.dimensionValue))
        throw new Error("Grouped history returned an unexpected or duplicate dimension value.");
      rows.set(record.dimensionValue, record);
    }
    values.forEach((value, index) => {
      const record = rows.get(value);
      if (!record) {
        histories[index].push(...Array.from({ length: (chunk.endMs - chunk.startMs) / bucketMs }, () => null));
      } else {
        if (!Array.isArray(record.value)) throw new Error("Grouped history returned an invalid value array.");
        const normalized = record.value.map(value => value === null ? null : numeric(value));
        histories[index].push(...parseDeepDiveChunk([{ ...record, value: normalized }], chunk.startMs, chunk.endMs, bucketMs));
      }
    });
  }
  return histories.map((history, index) => ({
    label: metric.label, values: history, scope: `Dimension: ${field} = ${values[index]}`, isTraffic: metric.isTraffic,
    inverted: metric.warningThreshold !== undefined && metric.criticalThreshold !== undefined && metric.warningThreshold > metric.criticalThreshold,
  }));
}

export async function fetchAffectedBreakdown(metric: HeatMetricConfig, target: DeepDiveTarget, field: string, label: string, timeline: (boolean | null)[], startMs: number, endMs: number, bucketMs: number, execute: DetailQuery = executeDetailQuery): Promise<AffectedBreakdown> {
  try {
    if (!target.dimensionField || target.dimensionValue === undefined) throw new Error("A verified dimension row is required.");
    const slices = new Map<string, AffectedSlice>();
    let hotTotal = 0, normalTotal = 0, hotAffected = 0, normalAffected = 0;
    for (const chunk of dqlHistoryChunks(startMs, endMs, bucketMs)) {
      const from = JSON.stringify(new Date(chunk.startMs).toISOString());
      const to = JSON.stringify(new Date(chunk.endMs).toISOString());
      const query = buildFrontendAffectedHistoryQuery(metric, target.dimensionField, target.dimensionValue, field, from, to, `${bucketMs / 60000}m`);
      const records = await execute(query, true);
      if (records.length > 500) throw new Error("More than 500 dimension values; a complete affected-event breakdown is unavailable.");
      const seen = new Set<string>();
      for (const record of records) {
        if (typeof record.name !== "string" || typeof record.unclassified !== "boolean") throw new Error("Affected-event query returned an invalid dimension.");
        const key = JSON.stringify([record.name, record.unclassified]);
        if (seen.has(key)) throw new Error("Affected-event query returned duplicate dimensions.");
        seen.add(key);
        const totals = countArray(record, "total", chunk.startMs, chunk.endMs, bucketMs);
        const affected = countArray(record, "affected", chunk.startMs, chunk.endMs, bucketMs);
        const slice = slices.get(key) ?? { name: record.name, unclassified: record.unclassified, hot: 0, normal: 0 };
        const offset = (chunk.startMs - startMs) / bucketMs;
        totals.forEach((total, index) => {
          if (affected[index] > total) throw new Error("Affected-event counts exceed the measurable event count.");
          if (timeline[offset + index] === true) {
            hotTotal += total; hotAffected += affected[index]; slice.hot += affected[index];
          } else if (timeline[offset + index] === false) {
            normalTotal += total; normalAffected += affected[index]; slice.normal += affected[index];
          }
        });
        slices.set(key, slice);
      }
    }
    return { label, slices: [...slices.values()].sort((a, b) => b.hot - a.hot), hotTotal, normalTotal, hotAffected, normalAffected };
  } catch (error) {
    return { label, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function scanDimensions(
  metrics: HeatMetricConfig[], endMs: number, bucketMs: number, analysisDays: number, riskZ: number, lookback: number,
  active: () => boolean, progress: (text: string) => void, execute: DetailQuery = executeDetailQuery,
): Promise<DimensionScanResult> {
  const startMs = endMs - analysisDays * 86400000;
  const groups: DimensionGroup[] = [];
  const excluded: string[] = [];
  for (const metric of metrics) {
    if (!active()) throw new Error("Dimension scan cancelled.");
    if (metric.isTraffic) {
      excluded.push(`${metric.label}: traffic is considered only as a potential leading indicator.`);
      continue;
    }
    const source = metricEntityField(metric.metricKey);
    const custom = !isSimpleMetric(metric);
    try {
      const defaults = source === "dt.smartscape.frontend" ? ["frontend.name", "page.name"] : source ? [source] : [];
      const dimensions = followTheRedDimensions(metric.dimensionConfig?.dimensions, defaults);
      if (!dimensions.length) throw new Error("No Follow the Red dimension is configured.");
      if (custom && dimensions.length !== 1) throw new Error("Custom row queries must identify exactly one configured row dimension.");
      if (metric.metricKey === "dt.service.request.failure_rate" && metric.type !== "ratio")
        throw new Error("This derived rate does not have a compatible scoped history.");
      for (const field of dimensions) {
        if (!active()) throw new Error("Dimension scan cancelled.");
        const group: DimensionGroup = { metric, field, source, custom, candidates: [], truncated: false };
        groups.push(group);
        try {
          progress(`Discovering ${metric.label} · ${field}`);
          const records = await execute(discoveryQuery(metric, field, source, custom, startMs, endMs, bucketMs), true);
          const rows = selectDimensionCandidates(records, custom);
          group.truncated = rows.length > LIMIT;
          group.candidates = rows.slice(0, LIMIT).map(row => ({
            name: row.name,
            target: custom
              ? { label: row.name, row: row.value, dimensions: metric.dimensionConfig?.dimensions }
              : { label: row.name, dimensionField: field, dimensionValue: row.value, dimensionSource: source },
          }));
          if (custom) {
            for (const candidate of group.candidates) {
              if (!active()) throw new Error("Dimension scan cancelled.");
              progress(`Analyzing ${metric.label} · ${field} · ${candidate.name}`);
              const history = await fetchDeepDiveSeries([metric], candidate.target, endMs, bucketMs, analysisDays, execute);
              const series = history.series[0];
              if (!series || !series.scope.startsWith("Configured row:")) {
                candidate.error = history.errors.join("; ") || "Scoped history is unavailable; persona-wide history was excluded.";
                continue;
              }
              candidate.series = series;
              candidate.analysis = analyzeDeepDive([series], 0, -1, riskZ, lookback);
              candidate.warning = warningHistory(metric, source, custom, series);
            }
          } else {
            progress(`Analyzing grouped history · ${metric.label} · ${field}`);
            const histories = await fetchGroupedDimensionHistory(group, startMs, endMs, bucketMs, active, execute);
            histories.forEach((series, index) => {
              group.candidates[index].series = series;
              group.candidates[index].analysis = analyzeDeepDive([series], 0, -1, riskZ, lookback);
              group.candidates[index].warning = warningHistory(metric, source, custom, series);
            });
          }
          const riskDominant = group.candidates.filter(candidate => candidate.analysis && candidate.analysis.valid >= 20
            && candidate.analysis.elevated >= 3 && (candidate.analysis.episodes >= 2 || candidate.analysis.longestEpisode >= 3))
            .sort((a, b) => b.analysis!.episodes - a.analysis!.episodes || b.analysis!.elevated - a.analysis!.elevated)[0];
          const warningDominant = group.candidates.filter(candidate => candidate.warning && candidate.warning.valid >= 20
            && candidate.warning.elevated >= 3 && (candidate.warning.episodes >= 2 || candidate.warning.longestEpisode >= 3))
            .sort((a, b) => b.warning!.episodes - a.warning!.episodes || b.warning!.elevated - a.warning!.elevated)[0];
          const dominant = riskDominant ?? warningDominant;
          const basis = riskDominant ? "risk" : "warning";
          if (dominant?.analysis && dominant.series) {
            if (!active()) throw new Error("Dimension scan cancelled.");
            const related = custom || !source ? [] : metrics.filter(other => other !== metric && isSimpleMetric(other) && metricEntityField(other.metricKey) === source
              && metrics.filter(item => item.label === other.label).length === 1 && other.label !== metric.label);
            const history = related.length ? await fetchDeepDiveSeries(related, dominant.target, endMs, bucketMs, analysisDays, execute) : { series: [], errors: [] };
            if (!active()) throw new Error("Dimension scan cancelled.");
            const compatible = history.series.filter(series => series.scope === dominant.series!.scope);
            const excludedScopes = history.series.filter(series => series.scope !== dominant.series!.scope).map(series => `${series.label}: incompatible scope excluded.`);
            const breakdowns: AffectedBreakdown[] = [];
            if (source === "dt.smartscape.frontend" && !custom) {
              for (const [fieldName, label] of [
                [metric.drilldownDimensionFirstField, metric.drilldownDimensionFirstLabel],
                [metric.drilldownDimensionSecondField, metric.drilldownDimensionSecondLabel],
              ]) {
                if (!active()) throw new Error("Dimension scan cancelled.");
                if (fieldName) {
                  progress(`Breaking down affected events · ${metric.label} · ${dominant.name} · ${label || fieldName}`);
                  breakdowns.push(await fetchAffectedBreakdown(metric, dominant.target, fieldName, label || fieldName, basis === "risk" ? dominant.analysis.timeline : dominant.warning!.timeline, startMs, endMs, bucketMs, execute));
                }
              }
            }
            group.detailed = { name: dominant.name, series: [dominant.series, ...compatible], errors: [...history.errors, ...excludedScopes], breakdowns, basis };
          }
        } catch (error) {
          if (!active()) throw error;
          group.error = error instanceof Error ? error.message : String(error);
        }
      }
    } catch (error) {
      if (!active()) throw error;
      excluded.push(`${metric.label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { groups, excluded, startMs, endMs };
}

export function analyzeDominant(group: DimensionGroup, riskZ: number, lookback: number, bucketMs: number) {
  if (!group.detailed) return null;
  const series = group.detailed.series;
  const patterns = analyzeAllBucketPatterns(series, riskZ, lookback, 0, series[0].values.length);
  return {
    metric: patterns.metrics.find(item => item.seriesIndex === 0),
    pairs: patterns.pairs.filter(pair => pair.first === series[0].label || pair.second === series[0].label),
    watchpoint: validateWatchpoint(series, 0, riskZ, lookback, 86400000 / bucketMs),
  };
}
