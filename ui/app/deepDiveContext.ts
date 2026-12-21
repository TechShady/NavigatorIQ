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
  sourceType?: string;
  targetType?: string;
}

const IMPACT_NODE_TYPES = [
  "FRONTEND", "SERVICE", "DATABASE", "DATABASE_SERVICE", "QUEUE", "MESSAGE_BROKER",
  "PROCESS", "PROCESS_GROUP", "PROCESS_GROUP_INSTANCE", "HOST", "CONTAINER", "K8S_CLUSTER",
  "K8S_NODE", "K8S_POD", "K8S_NAMESPACE", "K8S_DEPLOYMENT", "K8S_SERVICE",
];
const IMPACT_RELATIONSHIPS = ["calls", "runs_on", "contains", "belongs_to", "is_part_of"] as const;
type ImpactRelationship = typeof IMPACT_RELATIONSHIPS[number];
const IMPACT_RUNTIME_SOURCE_TYPES = ["SERVICE", "PROCESS", "PROCESS_GROUP", "PROCESS_GROUP_INSTANCE", "CONTAINER", "K8S_POD"];
const IMPACT_RUNTIME_TARGET_TYPES = ["PROCESS", "PROCESS_GROUP", "PROCESS_GROUP_INSTANCE", "HOST", "K8S_NODE", "K8S_POD"];
const CLASSIC_ENTITY_ID = /^[A-Z0-9_]+-[0-9A-Fa-f]{16}$/;
export const MAX_TOPOLOGY_NEIGHBORHOOD_BATCH_SIZE = 10;

function inTypes(field: string, types: string[]): string {
  return `in(${field}, array(${types.map(type => JSON.stringify(type)).join(", ")}))`;
}

function impactTopologyRelationshipFilter(relationship: ImpactRelationship): string {
  if (relationship === "calls") return "true";
  if (relationship === "runs_on")
    return `${inTypes("source_type", IMPACT_RUNTIME_SOURCE_TYPES)} and ${inTypes("target_type", IMPACT_RUNTIME_TARGET_TYPES)}`;
  return `${inTypes("source_type", IMPACT_NODE_TYPES)} and ${inTypes("target_type", IMPACT_NODE_TYPES)}`;
}

function entityType(id: string): string {
  return id.split("-", 1)[0] ?? "";
}

export function isImpactTopologyRelationship(edge: RelatedEntity): boolean {
  const sourceType = edge.sourceType ?? entityType(edge.source);
  const targetType = edge.targetType ?? entityType(edge.target);
  if (edge.relationship === "calls") return true;
  if (edge.relationship === "runs_on")
    return IMPACT_RUNTIME_SOURCE_TYPES.includes(sourceType) && IMPACT_RUNTIME_TARGET_TYPES.includes(targetType);
  return ["contains", "belongs_to", "is_part_of"].includes(edge.relationship)
    && IMPACT_NODE_TYPES.includes(sourceType) && IMPACT_NODE_TYPES.includes(targetType);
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
  return topologyNeighborhoodQuery([entityId], startMs, endMs, 201);
}

function topologyRelationshipQuery(relationship: ImpactRelationship, ids: string, start: string, end: string): string {
  return `smartscapeEdges ${JSON.stringify(relationship)}, from:${start}, to:${end}
| filter in(source_id, ${ids}) or in(target_id, ${ids})${relationship === "calls" ? "" : `\n| filter ${impactTopologyRelationshipFilter(relationship)}`}
| fields source=toString(source_id), target=toString(target_id), sourceType=source_type, targetType=target_type, relationship=${JSON.stringify(relationship)}, neighbor=toString(if(in(source_id, ${ids}), target_id, else:source_id)), name=getNodeName(if(in(source_id, ${ids}), target_id, else:source_id))`;
}

export function topologyNeighborhoodQuery(entityIds: string[], startMs: number, endMs: number, limit = 501): string {
  if (!entityIds.length || entityIds.some(entityId => !CLASSIC_ENTITY_ID.test(entityId)))
    throw new Error("Topology traversal requires verified Dynatrace entity IDs.");
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Topology query limit must be a positive integer.");
  const uniqueIds = [...new Set(entityIds)];
  if (uniqueIds.length > MAX_TOPOLOGY_NEIGHBORHOOD_BATCH_SIZE)
    throw new Error(`Topology neighborhood queries accept at most ${MAX_TOPOLOGY_NEIGHBORHOOD_BATCH_SIZE} entity IDs to stay within DQL expression limits.`);
  const ids = `array(${uniqueIds.map(entityId => `toSmartscapeId(${JSON.stringify(entityId)})`).join(", ")})`;
  const start = JSON.stringify(new Date(startMs).toISOString());
  const end = JSON.stringify(new Date(endMs).toISOString());
  const queries = IMPACT_RELATIONSHIPS.map(relationship => topologyRelationshipQuery(relationship, ids, start, end));
  const appended = queries.slice(1).map(query => `| append [\n${query}\n]`).join("\n");
  return `${queries[0]}
${appended}
| fieldsAdd relationPriority=if(relationship == "calls", 0, else:if(relationship == "runs_on", 1, else:2))
| sort relationPriority asc, source asc, target asc
| limit ${limit}`;
}

export function parseRelatedEntities(records: Record<string, unknown>[]): RelatedEntity[] {
  return records.map(record => {
    if (typeof record.source !== "string" || typeof record.target !== "string" || typeof record.relationship !== "string" || typeof record.neighbor !== "string")
      throw new Error("Topology returned incomplete entity identities.");
    return {
      source: record.source, target: record.target, relationship: record.relationship,
      neighbor: record.neighbor, name: typeof record.name === "string" ? record.name : record.neighbor,
      ...(typeof record.sourceType === "string" ? { sourceType: record.sourceType } : {}),
      ...(typeof record.targetType === "string" ? { targetType: record.targetType } : {}),
    };
  });
}

export function supportsProblemIdentity(target: DeepDiveTarget | undefined): target is DeepDiveTarget & { entityId: string } {
  return Boolean(target?.entityId && CLASSIC_ENTITY_ID.test(target.entityId));
}

export function problemOverlapQuery(entityId: string, startMs: number, endMs: number, observedMs: number, smartscape = false): string {
  const identity = smartscape
    ? `in(toSmartscapeId(${JSON.stringify(entityId)}), smartscape.affected_entity.ids)`
    : `in(${JSON.stringify(entityId)}, affected_entity_ids)`;
  return `fetch dt.davis.problems, from:${JSON.stringify(new Date(startMs - 60 * 86400000).toISOString())}, to:${JSON.stringify(new Date(observedMs).toISOString())}
| sort timestamp desc
| dedup event.id
| filter ${identity}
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
