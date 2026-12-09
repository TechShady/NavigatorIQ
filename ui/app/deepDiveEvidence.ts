import type { DeepDiveSeries } from "./deepDiveAnalysis";

export interface SpikeEpisode {
  start: number;
  end: number;
  peak: number;
}

export interface RecurrenceInterval {
  low: number;
  high: number;
  blocks: number;
}

export function recurrenceInterval(events: (boolean | null)[], bucketsPerDay: number): RecurrenceInterval | null {
  if (!Number.isInteger(bucketsPerDay) || bucketsPerDay < 1) throw new Error("Invalid daily bucket count.");
  const blocks: { valid: number; spikes: number }[] = [];
  for (let start = 0; start + bucketsPerDay <= events.length; start += bucketsPerDay) {
    const day = events.slice(start, start + bucketsPerDay);
    const valid = day.filter(value => value !== null).length;
    if (valid < bucketsPerDay * 0.75) continue;
    blocks.push({ valid, spikes: day.filter(value => value === true).length });
  }
  if (blocks.length < 10 || blocks.filter(block => block.spikes > 0).length < 3
    || blocks.every(block => block.spikes / block.valid === blocks[0].spikes / blocks[0].valid)) return null;
  let seed = 0x4e4951;
  const randomIndex = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 0x100000000 * blocks.length);
  };
  const estimates: number[] = [];
  for (let iteration = 0; iteration < 2000; iteration++) {
    let valid = 0, spikes = 0;
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[randomIndex()];
      valid += block.valid;
      spikes += block.spikes;
    }
    estimates.push(spikes / valid);
  }
  estimates.sort((a, b) => a - b);
  return { low: estimates[49], high: estimates[1949], blocks: blocks.length };
}

interface WindowResult {
  alarms: number;
  spikes: number;
  hits: number;
  total: number;
}

interface WindowBlock extends WindowResult {
  expected: number;
  complete: boolean;
}

export interface WatchpointBaseline {
  mean: number;
  std: number;
  inverted: boolean;
}

function fitBaseline(series: DeepDiveSeries, trainingEnd: number): WatchpointBaseline | null {
  const training = series.values.slice(0, trainingEnd).filter((value): value is number => value !== null && Number.isFinite(value));
  if (training.length < trainingEnd * 0.75 || training.length < 2) return null;
  const mean = training.reduce((sum, value) => sum + value, 0) / training.length;
  const std = Math.sqrt(training.reduce((sum, value) => sum + (value - mean) ** 2, 0) / training.length);
  return std > 0 ? { mean, std, inverted: Boolean(series.inverted) } : null;
}

function fixedScores(values: (number | null)[], baseline: WatchpointBaseline | null): (number | null)[] {
  return values.map(value => value === null || !Number.isFinite(value) || !baseline
    ? null : (baseline.inverted ? baseline.mean - value : value - baseline.mean) / baseline.std);
}

function evaluateWindows(primary: (number | null)[], indicator: (number | null)[], start: number, end: number, lookback: number, threshold: number, bucketsPerDay?: number): WindowResult & { blocks: WindowBlock[] } {
  const result = { alarms: 0, spikes: 0, hits: 0, total: 0 };
  const blocks = new Map<number, WindowBlock>();
  for (let i = start; i + lookback < end; i += lookback + 1) {
    if (primary[i] !== null && (primary[i] ?? 0) >= threshold) continue;
    const day = bucketsPerDay ? Math.floor((i - start) / bucketsPerDay) : 0;
    const block = blocks.get(day) ?? { alarms: 0, spikes: 0, hits: 0, total: 0, expected: 0, complete: !bucketsPerDay || start + (day + 1) * bucketsPerDay <= end };
    blocks.set(day, block);
    block.expected++;
    if (indicator[i] === null || primary[i] === null) continue;
    const future = primary.slice(i + 1, i + lookback + 1);
    if (future.some(value => value === null)) continue;
    const alarm = (indicator[i] ?? -Infinity) >= threshold;
    const spike = future.some(value => value !== null && value >= threshold);
    result.total++;
    block.total++;
    if (alarm) result.alarms++;
    if (alarm) block.alarms++;
    if (spike) result.spikes++;
    if (spike) block.spikes++;
    if (alarm && spike) result.hits++;
    if (alarm && spike) block.hits++;
  }
  return { ...result, blocks: [...blocks.values()] };
}

function watchpointIntervals(blocks: WindowBlock[]) {
  const usable = blocks.filter(block => block.complete && block.expected >= 12 && block.total / block.expected >= 0.75);
  if (usable.length < 10 || usable.filter(block => block.alarms > 0).length < 3 || usable.filter(block => block.spikes > 0).length < 3) return null;
  let seed = 0x57415443;
  const precision: number[] = [], difference: number[] = [];
  for (let iteration = 0; iteration < 2000; iteration++) {
    let total = 0, alarms = 0, spikes = 0, hits = 0;
    for (let i = 0; i < usable.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const block = usable[Math.floor(seed / 0x100000000 * usable.length)];
      total += block.total;
      alarms += block.alarms;
      spikes += block.spikes;
      hits += block.hits;
    }
    if (alarms === 0 || total === alarms) continue;
    precision.push(hits / alarms);
    difference.push(hits / alarms - (spikes - hits) / (total - alarms));
  }
  if (precision.length < 1900) return null;
  precision.sort((a, b) => a - b);
  difference.sort((a, b) => a - b);
  if (precision[0] === precision[precision.length - 1] || difference[0] === difference[difference.length - 1]) return null;
  const low = Math.floor(precision.length * 0.025), high = Math.floor(precision.length * 0.975);
  return { precisionLow: precision[low], precisionHigh: precision[high], differenceLow: difference[low], differenceHigh: difference[high], days: usable.length };
}

export interface Watchpoint {
  label: string;
  indicatorIndex: number;
  trainingEnd: number;
  primaryBaseline: WatchpointBaseline;
  indicatorBaseline: WatchpointBaseline;
  total: number;
  alarms: number;
  spikes: number;
  hits: number;
  precision: number;
  recall: number;
  lift: number;
  falseAlertRate: number;
  interval: ReturnType<typeof watchpointIntervals>;
}

export function validateWatchpoint(series: DeepDiveSeries[], primaryIndex: number, threshold: number, lookback: number, bucketsPerDay?: number): Watchpoint | null {
  const primarySeries = series[primaryIndex];
  if (!primarySeries || !Number.isInteger(lookback) || lookback < 1 || !Number.isFinite(threshold) || threshold <= 0)
    throw new Error("Invalid prediction settings.");
  const length = primarySeries.values.length;
  if (series.some(item => item.values.length !== length)) throw new Error("Prediction series must have aligned buckets.");
  const split = Math.floor(length * 2 / 3);
  const baselines = series.map(item => fitBaseline(item, split));
  const scored = series.map((item, index) => fixedScores(item.values, baselines[index]));
  const primary = scored[primaryIndex];
  const ranked = series.flatMap((item, index) => {
    if (index === primaryIndex) return [];
    const training = evaluateWindows(primary, scored[index], 0, split, lookback, threshold);
    if (training.total < 60 || training.alarms < 10 || training.spikes < 10 || training.hits < 5) return [];
    const lift = training.hits / training.alarms / (training.spikes / training.total);
    return lift > 1 ? [{ index, lift }] : [];
  }).sort((a, b) => b.lift - a.lift);
  if (!ranked.length) return null;
  const selected = ranked[0].index;
  const primaryBaseline = baselines[primaryIndex];
  const indicatorBaseline = baselines[selected];
  if (!primaryBaseline || !indicatorBaseline) return null;
  const result = evaluateWindows(primary, scored[selected], split, length, lookback, threshold, bucketsPerDay);
  if (result.total < 60 || result.alarms < 10 || result.spikes < 10 || result.hits < 5) return null;
  const precision = result.hits / result.alarms;
  const lift = precision / (result.spikes / result.total);
  if (lift <= 1) return null;
  return {
    label: series[selected].label, indicatorIndex: selected, trainingEnd: split, primaryBaseline, indicatorBaseline, ...result,
    precision, recall: result.hits / result.spikes, lift,
    falseAlertRate: (result.alarms - result.hits) / result.alarms,
    interval: bucketsPerDay && Number.isInteger(bucketsPerDay) && bucketsPerDay > 0 ? watchpointIntervals(result.blocks) : null,
  };
}

export function evaluateSavedWatchpoint(
  primary: (number | null)[], indicator: (number | null)[],
  primaryBaseline: WatchpointBaseline, indicatorBaseline: WatchpointBaseline,
  threshold: number, lookback: number,
): WindowResult {
  if (primary.length !== indicator.length || !Number.isInteger(lookback) || lookback < 1
    || !Number.isFinite(threshold) || threshold <= 0
    || ![primaryBaseline, indicatorBaseline].every(baseline =>
      Number.isFinite(baseline.mean) && Number.isFinite(baseline.std) && baseline.std > 0))
    throw new Error("Invalid saved watchpoint data or baseline.");
  const { total, alarms, spikes, hits } = evaluateWindows(
    fixedScores(primary, primaryBaseline), fixedScores(indicator, indicatorBaseline),
    0, primary.length, lookback, threshold,
  );
  return { total, alarms, spikes, hits };
}
