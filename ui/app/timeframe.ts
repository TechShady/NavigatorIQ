import { parseTimeAsTimeValue } from "@dynatrace-sdk/units";
import type { TimeframeInfo } from "./types";

export interface TimeframeSelection {
  from: string;
  to: string;
}

const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
export const WARNING_DURATION_MS = 7 * DAY;

export function getTimeframeInfo(selection: TimeframeSelection, now = Date.now()): TimeframeInfo {
  const start = parseTimeAsTimeValue(selection.from, now);
  const end = parseTimeAsTimeValue(selection.to, now);
  const from = Date.parse(start?.absoluteDate ?? "");
  const to = Date.parse(end?.absoluteDate ?? "");
  const duration = to - from;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("Select a valid timeframe with an end after its start.");
  if (duration > 1498 * 30 * DAY) throw new Error("This timeframe exceeds the supported timeseries range.");
  if (from - duration < Date.parse("1677-09-21T00:12:43.146Z") || to > Date.parse("2262-04-11T23:47:16.854Z")) {
    throw new Error("The selected timeframe or its preceding comparison period is outside the supported date range.");
  }

  const targetMinutes = duration / MINUTE / 100;
  const intervals = [1, 2, 3, 5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720, 1440];
  const minutes = intervals.find(value => value >= targetMinutes)
    ?? Math.min(30, Math.ceil(targetMinutes / 1440)) * 1440;
  const interval = minutes % 1440 === 0 ? `${minutes / 1440}d` : minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
  const bucketLabel = minutes >= 1440 ? `${minutes / 1440}-day` : minutes >= 60 ? `${minutes / 60}-hour` : `${minutes}-min`;
  const quote = (ms: number) => JSON.stringify(new Date(ms).toISOString());
  return {
    label: `${new Date(from).toLocaleString()} - ${new Date(to).toLocaleString()}`,
    from: quote(from),
    to: quote(to),
    prevFrom: quote(from - duration),
    prevTo: quote(from),
    prevLabel: "the preceding equal period",
    interval,
    bucketLabel,
  };
}

export function intervalMilliseconds(interval: string): number {
  const match = /^(\d+)([mhd])$/.exec(interval);
  if (!match) throw new Error(`Unsupported bucket interval: ${interval}`);
  return Number(match[1]) * (match[2] === "d" ? DAY : match[2] === "h" ? 60 * MINUTE : MINUTE);
}
