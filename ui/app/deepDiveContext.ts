import type { HeatMetricConfig } from "./types";
import type { DeepDiveSeries } from "./deepDiveAnalysis";

export interface DeepDiveTarget {
  label: string;
  entityId?: string;
  entityField?: string;
  row?: string;
  page?: string;
  dimensions?: string;
  dimensionField?: string;
  dimensionValue?: string;
  dimensionSource?: string;
}

export type ContextEvidence<T> =
  | { status: "available"; data: T }
  | { status: "unavailable" | "error"; reason: string };

export interface RelatedEntity {
  source: string;
  target: string;
  relationship: string;
  neighbor: string;
  name: string;
}

export interface RetainedProblem {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  ongoing: boolean;
}

export interface CountExposure {
  label: string;
  scope: string;
  total: number;
  covered: number;
  expected: number;
}

export function topologyQuery(entityId: string, startMs: number, endMs: number): string {
  const id = `toSmartscapeId(${JSON.stringify(entityId)})`;
  return `smartscapeEdges "*", from:${JSON.stringify(new Date(startMs).toISOString())}, to:${JSON.stringify(new Date(endMs).toISOString())}
| filter source_id == ${id} or target_id == ${id}
| fields source=toString(source_id), target=toString(target_id), relationship=type, neighbor=toString(if(source_id == ${id}, target_id, else:source_id)), name=getNodeName(if(source_id == ${id}, target_id, else:source_id))
| limit 201`;
}

export function parseRelatedEntities(records: Record<string, unknown>[]): RelatedEntity[] {
  if (records.length > 200) throw new Error("More than 200 topology edges were returned; narrow the entity scope before interpreting relationships.");
  return records.map(record => {
    if (typeof record.source !== "string" || typeof record.target !== "string" || typeof record.relationship !== "string" || typeof record.neighbor !== "string")
      throw new Error("Topology returned incomplete entity identities.");
    return {
      source: record.source, target: record.target, relationship: record.relationship,
      neighbor: record.neighbor, name: typeof record.name === "string" ? record.name : record.neighbor,
    };
  });
}

export function supportsProblemIdentity(target: DeepDiveTarget | undefined): target is DeepDiveTarget & { entityId: string } {
  return Boolean(target?.entityId && /^[A-Z_]+-[0-9A-Fa-f]{16}$/.test(target.entityId));
}

export function problemOverlapQuery(entityId: string, startMs: number, endMs: number, observedMs: number): string {
  return `fetch dt.davis.problems, from:${JSON.stringify(new Date(startMs - 60 * 86400000).toISOString())}, to:${JSON.stringify(new Date(observedMs).toISOString())}
| sort timestamp desc
| dedup event.id
| filter in(${JSON.stringify(entityId)}, affected_entity_ids)
| filter event.start < toTimestamp(${JSON.stringify(new Date(endMs).toISOString())})
| filter event.status == "ACTIVE" or isNull(event.end) or event.end > toTimestamp(${JSON.stringify(new Date(startMs).toISOString())})
| fields id=event.id, title=event.name, start=event.start, end=event.end, status=event.status
| limit 10001`;
}

function time(value: unknown): number {
  return value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
}

export function parseRetainedProblems(records: Record<string, unknown>[], endMs: number): RetainedProblem[] {
  if (records.length > 10000) throw new Error("More than 10,000 matching problems were returned; problem overlap is incomplete.");
  const problems = new Map<string, RetainedProblem>();
  for (const record of records) {
    const ongoing = record.status === "ACTIVE";
    const startMs = time(record.start);
    const problemEnd = ongoing ? endMs : time(record.end);
    if (typeof record.id !== "string" || !record.id || !Number.isFinite(startMs) || !Number.isFinite(problemEnd)
      || (!ongoing && record.status !== "CLOSED") || (!ongoing && problemEnd <= startMs))
      throw new Error("A retained problem has an unknown lifecycle or invalid interval; overlap cannot be determined.");
    if (problems.has(record.id)) throw new Error("Duplicate retained problem identities were returned.");
    problems.set(record.id, {
      id: record.id, title: typeof record.title === "string" ? record.title : record.id,
      startMs, endMs: problemEnd, ongoing,
    });
  }
  return [...problems.values()];
}

export function overlappingProblems(problems: RetainedProblem[], startMs: number, endMs: number): RetainedProblem[] {
  return problems.filter(problem => problem.startMs < endMs && problem.endMs > startMs);
}

export function countExposure(series: DeepDiveSeries, events: (boolean | null)[], start = 0, end = events.length): CountExposure {
  if (series.values.length !== events.length) throw new Error("Impact history must align with the primary history.");
  let total = 0, covered = 0, expected = 0;
  for (let index = start; index < end; index++) {
    if (events[index] !== true) continue;
    expected++;
    const value = series.values[index];
    if (value === null || !Number.isFinite(value)) continue;
    if (value < 0) throw new Error("A count history contains negative values.");
    total += value;
    covered++;
  }
  return { label: series.label, scope: series.scope, total, covered, expected };
}

export function isCountMetric(metric: HeatMetricConfig): boolean {
  return metric.aggregation === "sum" && metric.displayUnit === "count"
    && (!metric.type || metric.type === "single") && !metric.dqlQuery?.trim() && !metric.denominatorKey;
}
