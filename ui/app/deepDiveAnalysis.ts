export interface DeepDiveSeries {
  label: string;
  values: (number | null)[];
  inverted?: boolean;
  isTraffic?: boolean;
  scope: string;
}

export function spikeEpisodes(events: (boolean | null)[], scores: (number | null)[]): SpikeEpisode[] {
  if (events.length !== scores.length) throw new Error("Episode events and scores must align.");
  const episodes: SpikeEpisode[] = [];
  let current: SpikeEpisode | undefined;
  events.forEach((event, index) => {
    if (event === true) {
      if (!current) {
        current = { start: index, end: index + 1, peak: scores[index] ?? 0 };
        episodes.push(current);
      } else {
        current.end = index + 1;
        current.peak = Math.max(current.peak, scores[index] ?? 0);
      }
    } else {
      current = undefined;
    }
  });
  return episodes;
}

export interface LeadingIndicator {
  label: string;
  count: number;
  eligible: number;
  baselineCount: number;
  baselineEligible: number;
  medianLeadBuckets: number | null;
  episodeCount: number;
  episodeEligible: number;
}

export interface PairAnalysis {
  label: string;
  count: number;
  valid: number;
  primaryCount: number;
  indicators: LeadingIndicator[];
}

export interface DeepDiveAnalysis {
  valid: number;
  elevated: number;
  timeline: (boolean | null)[];
  episodes: number;
  episodeList: SpikeEpisode[];
  longestEpisode: number;
  peakZ: number;
  indicators: LeadingIndicator[];
  pairs: PairAnalysis[];
  currentAvailable: boolean;
  currentElevated: boolean;
}

function scores(series: DeepDiveSeries): (number | null)[] {
  const valid = series.values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (valid.length < 2) return series.values.map(() => null);
  const mean = valid.reduce((sum, value) => sum + value, 0) / valid.length;
  const deviation = Math.sqrt(valid.reduce((sum, value) => sum + (value - mean) ** 2, 0) / valid.length);
  return series.values.map(value => value === null || !Number.isFinite(value)
    ? null
    : deviation === 0 ? 0 : (series.inverted ? mean - value : value - mean) / deviation);
}

export function deepDiveScoreAt(series: DeepDiveSeries, index: number): number | null {
  return scores(series)[index] ?? null;
}

function leading(
  events: (boolean | null)[],
  series: DeepDiveSeries[],
  scored: (number | null)[][],
  excluded: Set<number>,
  threshold: number,
  lookback: number,
): LeadingIndicator[] {
  return series.flatMap((item, index) => {
    if (excluded.has(index)) return [];
    let count = 0, eligible = 0, baselineCount = 0, baselineEligible = 0, episodeCount = 0, episodeEligible = 0;
    const leads: number[] = [];
    for (let i = lookback; i < events.length; i++) {
      if (events[i] === null) continue;
      const previous = scored[index].slice(i - lookback, i);
      if (previous.length !== lookback || previous.some(value => value === null)) continue;
      let lead = 0;
      for (let lag = 1; lag <= lookback; lag++) {
        const score = scored[index][i - lag];
        if (score !== null && score >= threshold) { lead = lag; break; }
      }
      if (events[i]) {
        eligible++;
        if (lead) { count++; leads.push(lead); }
        if (events[i - 1] === false) {
          episodeEligible++;
          if (lead) episodeCount++;
        }
      } else {
        baselineEligible++;
        if (lead) baselineCount++;
      }
    }
    if (!count) return [];
    leads.sort((a, b) => a - b);
    const mid = Math.floor(leads.length / 2);
    const medianLeadBuckets = leads.length % 2 ? leads[mid] : (leads[mid - 1] + leads[mid]) / 2;
    return [{ label: item.label, count, eligible, baselineCount, baselineEligible, medianLeadBuckets, episodeCount, episodeEligible }];
  }).sort((a, b) => b.count / b.eligible - a.count / a.eligible || b.count - a.count);
}

export function analyzeDeepDive(
  series: DeepDiveSeries[],
  primaryIndex: number,
  currentIndex: number,
  threshold: number,
  lookback: number,
): DeepDiveAnalysis {
  if (!series[primaryIndex] || !Number.isFinite(threshold) || threshold <= 0 || !Number.isInteger(lookback) || lookback < 1)
    throw new Error("Invalid Deep Dive metric or analysis settings.");
  const length = series[primaryIndex].values.length;
  if (series.some(item => item.values.length !== length)) throw new Error("Deep Dive series must have aligned buckets.");
  const scored = series.map(scores);
  const primary = scored[primaryIndex];
  const events = primary.map(value => value === null ? null : value >= threshold);
  let valid = 0, elevated = 0, episodes = 0, run = 0, longestEpisode = 0, peakZ = 0;
  for (let i = 0; i < length; i++) {
    if (events[i] !== null) valid++;
    if (events[i]) {
      elevated++;
      if (run === 0) episodes++;
      longestEpisode = Math.max(longestEpisode, ++run);
      peakZ = Math.max(peakZ, primary[i] ?? 0);
    } else run = 0;
  }
  const currentAvailable = currentIndex >= 0 && currentIndex < length && primary[currentIndex] !== null;
  const currentElevated = currentAvailable && (primary[currentIndex] ?? -Infinity) >= threshold;
  const pairs = currentElevated ? series.flatMap((item, index): PairAnalysis[] => {
    if (index === primaryIndex || item.isTraffic || scored[index][currentIndex] === null
      || (scored[index][currentIndex] ?? -Infinity) < threshold) return [];
    const pairEvents = events.map((event, i) => event === null || scored[index][i] === null
      ? null : event && (scored[index][i] ?? -Infinity) >= threshold);
    let count = 0, pairValid = 0, primaryCount = 0;
    pairEvents.forEach((event, i) => {
      if (event === null) return;
      pairValid++;
      if (events[i]) primaryCount++;
      if (event) count++;
    });
    return [{
      label: item.label, count, valid: pairValid, primaryCount,
      indicators: leading(pairEvents, series, scored, new Set([primaryIndex, index]), threshold, lookback),
    }];
  }).sort((a, b) => b.count - a.count) : [];
  return {
    valid, elevated, timeline: events, episodes, episodeList: spikeEpisodes(events, primary), longestEpisode, peakZ, currentAvailable, currentElevated, pairs,
    indicators: leading(events, series, scored, new Set([primaryIndex]), threshold, lookback),
  };
}

export interface AllBucketMetricPattern {
  label: string;
  scope: string;
  seriesIndex: number;
  valid: number;
  elevated: number;
  episodes: number;
  selectedValid: number;
  selectedElevated: number;
  indicators: LeadingIndicator[];
}

export interface AllBucketPairPattern {
  first: string;
  second: string;
  firstScope: string;
  secondScope: string;
  valid: number;
  firstElevated: number;
  secondElevated: number;
  together: number;
  episodes: number;
  lift: number;
}

export function analyzeAllBucketPatterns(
  series: DeepDiveSeries[],
  threshold: number,
  lookback: number,
  selectedStart: number,
  selectedEnd: number,
): { metrics: AllBucketMetricPattern[]; pairs: AllBucketPairPattern[]; selectedBuckets: number; totalBuckets: number } {
  if (!Number.isFinite(threshold) || threshold <= 0 || !Number.isInteger(lookback) || lookback < 1
    || !Number.isInteger(selectedStart) || !Number.isInteger(selectedEnd) || selectedStart < 0 || selectedEnd < selectedStart)
    throw new Error("Invalid all-bucket analysis settings.");
  const length = series[0]?.values.length ?? 0;
  if (series.some(item => item.values.length !== length) || selectedEnd > length)
    throw new Error("All-bucket series and selected range must be aligned.");
  const scored = series.map(scores);
  const events = scored.map(values => values.map(value => value === null ? null : value >= threshold));
  const indexes = series.flatMap((item, index) => item.isTraffic ? [] : [index]);
  const metrics = indexes.map((index): AllBucketMetricPattern => {
    const timeline = events[index];
    const selected = timeline.slice(selectedStart, selectedEnd);
    const indicators = leading(timeline, series, scored, new Set([index]), threshold, lookback)
      .sort((a, b) => {
        const difference = (item: LeadingIndicator) => item.baselineEligible ? item.count / item.eligible - item.baselineCount / item.baselineEligible : -Infinity;
        return difference(b) - difference(a) || b.episodeCount - a.episodeCount || b.eligible - a.eligible;
      });
    return {
      label: series[index].label, scope: series[index].scope, seriesIndex: index,
      valid: timeline.filter(value => value !== null).length,
      elevated: timeline.filter(value => value === true).length,
      episodes: spikeEpisodes(timeline, scored[index]).length,
      selectedValid: selected.filter(value => value !== null).length,
      selectedElevated: selected.filter(value => value === true).length,
      indicators,
    };
  }).sort((a, b) => b.episodes - a.episodes || b.elevated - a.elevated || a.label.localeCompare(b.label));

  const pairs: AllBucketPairPattern[] = [];
  for (let a = 0; a < indexes.length; a++) {
    for (let b = a + 1; b < indexes.length; b++) {
      const firstIndex = indexes[a], secondIndex = indexes[b];
      let valid = 0, firstElevated = 0, secondElevated = 0, together = 0;
      const joint = events[firstIndex].map((first, index) => {
        const second = events[secondIndex][index];
        if (first === null || second === null) return null;
        valid++;
        if (first) firstElevated++;
        if (second) secondElevated++;
        if (first && second) together++;
        return first && second;
      });
      if (together === 0) continue;
      pairs.push({
        first: series[firstIndex].label, second: series[secondIndex].label,
        firstScope: series[firstIndex].scope, secondScope: series[secondIndex].scope,
        valid, firstElevated, secondElevated, together,
        episodes: spikeEpisodes(joint, joint.map(value => value === null ? null : Number(value))).length,
        lift: together * valid / (firstElevated * secondElevated),
      });
    }
  }
  pairs.sort((a, b) => b.episodes - a.episodes || b.lift - a.lift || b.together - a.together);
  return { metrics, pairs, selectedBuckets: selectedEnd - selectedStart, totalBuckets: length };
}

export function analyzePairLeading(series: DeepDiveSeries[], firstIndex: number, secondIndex: number, threshold: number, lookback: number): LeadingIndicator[] {
  if (!series[firstIndex] || !series[secondIndex] || firstIndex === secondIndex || !Number.isFinite(threshold) || threshold <= 0
    || !Number.isInteger(lookback) || lookback < 1 || series.some(item => item.values.length !== series[firstIndex].values.length))
    throw new Error("Invalid pair leading-indicator settings.");
  const scored = series.map(scores);
  const events = scored[firstIndex].map((first, index) => {
    const second = scored[secondIndex][index];
    return first === null || second === null ? null : first >= threshold && second >= threshold;
  });
  return leading(events, series, scored, new Set([firstIndex, secondIndex]), threshold, lookback);
}

export function deepDiveTimelineBins(events: (boolean | null)[], maxBins: number) {
  if (!Number.isInteger(maxBins) || maxBins < 1) throw new Error("Timeline bin count must be a positive integer.");
  const binCount = Math.min(events.length, maxBins);
  return Array.from({ length: binCount }, (_, index) => {
    const start = Math.floor(index * events.length / binCount);
    const end = Math.floor((index + 1) * events.length / binCount);
    const slice = events.slice(start, end);
    return {
      start, end,
      valid: slice.filter(value => value !== null).length,
      elevated: slice.filter(value => value === true).length,
    };
  });
}
import type { HeatBucketDetail, HeatMetricConfig } from "./types";

function timestamp(value: unknown): number {
  return value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
}

export function parseDeepDiveChunk(records: Record<string, unknown>[], start: number, end: number, bucketMs: number): (number | null)[] {
  const count = (end - start) / bucketMs;
  if (!Number.isInteger(count) || count < 1) throw new Error("Invalid history interval.");
  if (!records.length) return Array.from({ length: count }, (): number | null => null);
  if (records.length === 1 && Array.isArray(records[0].value)) {
    const record = records[0];
    const raw = record.value;
    if (!Array.isArray(raw)) throw new Error("History query did not return a value array.");
    const timeframe = record.timeframe;
    if (!timeframe || typeof timeframe !== "object" || !("start" in timeframe) || !("end" in timeframe)
      || timestamp(timeframe.start) !== start || timestamp(timeframe.end) !== end || raw.length !== count)
      throw new Error("History query returned a different timeframe or bucket resolution.");
    return raw.map((value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null);
  }
  const values: (number | null)[] = Array.from({ length: count }, (): number | null => null);
  for (const record of records) {
    const time = timestamp(record.slot ?? record.timeBucket ?? record.timestamp);
    const index = (time - start) / bucketMs;
    if (!Number.isInteger(index) || index < 0 || index >= count || typeof record.value !== "number" || !Number.isFinite(record.value))
      throw new Error("History query must return aligned timestamped numeric value buckets.");
    if (values[index] !== null) throw new Error("History query returned duplicate timestamps.");
    values[index] = record.value;
  }
  return values;
}

export function selectDeepDiveCandidates(details: HeatBucketDetail[], metrics: HeatMetricConfig[], threshold: number) {
  const episodes: { metric: HeatMetricConfig; bucketIndex: number; score: number }[] = [];
  let best: { metric: HeatMetricConfig; bucketIndex: number; score: number } | undefined;
  for (const detail of details) {
    const drivers = detail.metrics.filter(metric => !metric.isTraffic && metric.zScore >= threshold)
      .sort((a, b) => b.zScore - a.zScore);
    const metric = drivers.length ? metrics.find(item => item.label === drivers[0].label) : undefined;
    if (metric) {
      if (!best || drivers[0].zScore > best.score) best = { metric, bucketIndex: detail.bucketIndex, score: drivers[0].zScore };
    } else if (best) {
      episodes.push(best);
      best = undefined;
    }
  }
  if (best) episodes.push(best);
  return episodes.sort((a, b) => b.score - a.score).slice(0, 4);
}

import type { SpikeEpisode } from "./deepDiveEvidence";

