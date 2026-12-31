import type { HeatMetricConfig } from "./types";
import type { RelatedEntity } from "./deepDiveContext";

const CLASSIC_ENTITY_ID = /^[A-Z0-9_]+-[0-9A-Fa-f]{16}$/;
const SERVICE_TIMELINE_INTERVALS = new Set(["5m", "1h", "6h", "1d"]);

function entityId(value: string): string {
  if (!CLASSIC_ENTITY_ID.test(value)) throw new Error("Impact analysis requires a verified Dynatrace entity ID.");
  return `toSmartscapeId(${JSON.stringify(value)})`;
}

function entityIds(values: string[]): string {
  const unique = [...new Set(values)];
  if (!unique.length || unique.some(value => !CLASSIC_ENTITY_ID.test(value))) throw new Error("Impact analysis requires verified Dynatrace entity IDs.");
  return `array(${unique.map(value => `toSmartscapeId(${JSON.stringify(value)})`).join(", ")})`;
}

function validateTimelineInterval(interval: string): void {
  if (!SERVICE_TIMELINE_INTERVALS.has(interval)) throw new Error("Unsupported service timeline interval.");
}

export interface ImpactCohorts {
  affectedSessions: number;
  affectedConverted: number;
  baselineSessions: number;
  baselineConverted: number;
  affectedInstances?: number;
  baselineInstances?: number;
}

export interface ProcessCpuEvidence {
  processId: string;
  processName: string;
  hostCpu: number;
  processCpu: number;
}

export interface ServiceCallEvidence {
  callerId: string;
  callerName: string;
  calleeId: string;
  calleeName: string;
  calls: number;
  callerRequests: number;
  observedRequests: number;
  failures: number;
  knownFailures: number;
}

export interface ServiceTrafficEvidence {
  serviceId: string;
  serviceName: string;
  requests: number;
  failures: number;
}

export interface ServiceLatencyEvidence {
  serviceId: string;
  serviceName: string;
  avgMs: number;
  p95Ms: number;
}

export interface ServiceTrafficSeries {
  serviceId: string;
  requests: (number | null)[];
  failures: (number | null)[];
}

export interface ServiceLatencySeries {
  serviceId: string;
  p95Ms: (number | null)[];
  samples: (number | null)[];
}

export interface SessionImpactEvidence {
  requests: number;
  sessions: number;
  users: number;
}

function count(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function finite(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

export function parseImpactCohorts(records: Record<string, unknown>[]): ImpactCohorts | undefined {
  if (records.length !== 1) return undefined;
  const record = records[0];
  const affectedSessions = count(record.affectedSessions ?? record.selectedSessions);
  const affectedConverted = count(record.affectedConverted ?? record.selectedConverted);
  const baselineSessions = count(record.baselineSessions);
  const baselineConverted = count(record.baselineConverted);
  const affectedInstances = count(record.affectedInstances);
  const baselineInstances = count(record.baselineInstances);
  const hasInstanceCounts = record.affectedInstances !== undefined || record.baselineInstances !== undefined;
  if (affectedSessions === undefined || affectedConverted === undefined || baselineSessions === undefined || baselineConverted === undefined
    || affectedConverted > affectedSessions || baselineConverted > baselineSessions
    || (hasInstanceCounts && (affectedInstances === undefined || baselineInstances === undefined))) return undefined;
  return {
    affectedSessions,
    affectedConverted,
    baselineSessions,
    baselineConverted,
    ...(affectedInstances === undefined || baselineInstances === undefined ? {} : { affectedInstances, baselineInstances }),
  };
}

export function priorityForMetric(metric: HeatMetricConfig, value: number | undefined): "critical" | "warning" | "normal" | "unrated" {
  if (value === undefined || !Number.isFinite(value)
    || metric.warningThreshold === undefined || metric.criticalThreshold === undefined
    || !Number.isFinite(metric.warningThreshold) || !Number.isFinite(metric.criticalThreshold)
    || metric.warningThreshold === metric.criticalThreshold) return "unrated";
  const lowIsWorse = metric.warningThreshold > metric.criticalThreshold;
  if (lowIsWorse) {
    if (value <= metric.criticalThreshold) return "critical";
    if (value <= metric.warningThreshold) return "warning";
  } else {
    if (value >= metric.criticalThreshold) return "critical";
    if (value >= metric.warningThreshold) return "warning";
  }
  return "normal";
}

export function buildHostProcessCpuQuery(hostId: string, from: string, to: string): string {
  const host = entityId(hostId);
  return `timeseries hostCpu=avg(dt.host.cpu.usage, scalar:true), processCpu=avg(dt.process.cpu.usage, scalar:true), by:{dt.smartscape.host, dt.smartscape.process}, filter:dt.smartscape.host == ${host}, from:${from}, to:${to}
| fields hostId=toString(dt.smartscape.host), processId=toString(dt.smartscape.process), processName=coalesce(getNodeName(dt.smartscape.process), toString(dt.smartscape.process)), hostCpu, processCpu
| sort processCpu desc
| limit 21`;
}

export function parseHostProcessCpu(records: Record<string, unknown>[]): ProcessCpuEvidence[] {
  return records.map(record => {
    const hostCpu = finite(record.hostCpu);
    const processCpu = finite(record.processCpu);
    if (typeof record.processId !== "string" || !CLASSIC_ENTITY_ID.test(record.processId)
      || typeof record.processName !== "string" || hostCpu === undefined || processCpu === undefined)
      throw new Error("Host/process CPU query returned incomplete or invalid evidence.");
    return { processId: record.processId, processName: record.processName, hostCpu, processCpu };
  });
}

export function buildServiceTrafficQuery(serviceIds: string[], from: string, to: string): string {
  const ids = entityIds(serviceIds);
  return `timeseries requests=sum(dt.service.request.count, scalar:true), failures=sum(dt.service.request.failure_count, scalar:true), by:{dt.smartscape.service}, filter:in(dt.smartscape.service, ${ids}), from:${from}, to:${to}
| fields serviceId=toString(dt.smartscape.service), serviceName=coalesce(getNodeName(dt.smartscape.service), toString(dt.smartscape.service)), requests, failures
| sort failures desc
| limit 51`;
}

export function parseServiceTraffic(records: Record<string, unknown>[]): ServiceTrafficEvidence[] {
  return records.map(record => {
    const requests = finite(record.requests);
    const failures = finite(record.failures);
    if (typeof record.serviceId !== "string" || !CLASSIC_ENTITY_ID.test(record.serviceId)
      || typeof record.serviceName !== "string" || requests === undefined || failures === undefined || failures > requests)
      throw new Error("Service traffic query returned incomplete or invalid evidence.");
    return { serviceId: record.serviceId, serviceName: record.serviceName, requests, failures };
  });
}

function parseSeriesValues(value: unknown, field: string): (number | null)[] {
  if (!Array.isArray(value)) throw new Error(`Service timeline query returned an invalid ${field} series.`);
  return value.map(item => {
    if (item === null) return null;
    const parsed = finite(item);
    if (parsed === undefined) throw new Error(`Service timeline query returned an invalid ${field} value.`);
    return parsed;
  });
}

export function buildServiceTrafficTimelineQuery(serviceIds: string[], from: string, to: string, interval: string): string {
  validateTimelineInterval(interval);
  const ids = entityIds(serviceIds);
  const uniqueCount = new Set(serviceIds).size;
  return `timeseries requests=sum(dt.service.request.count), failures=sum(dt.service.request.failure_count), by:{dt.smartscape.service}, filter:in(dt.smartscape.service, ${ids}), from:${from}, to:${to}, interval:${interval}
| fields serviceId=toString(dt.smartscape.service), requests, failures
| limit ${uniqueCount}`;
}

export function parseServiceTrafficSeries(records: Record<string, unknown>[]): ServiceTrafficSeries[] {
  return records.map(record => {
    const requests = parseSeriesValues(record.requests, "request");
    const failures = parseSeriesValues(record.failures, "failure");
    if (typeof record.serviceId !== "string" || !CLASSIC_ENTITY_ID.test(record.serviceId)
      || requests.length !== failures.length)
      throw new Error("Service timeline query returned incomplete or invalid traffic data.");
    return { serviceId: record.serviceId, requests, failures };
  });
}

export function buildServiceLatencyTimelineQuery(serviceIds: string[], from: string, to: string, interval: string): string {
  validateTimelineInterval(interval);
  const ids = entityIds(serviceIds);
  const uniqueCount = new Set(serviceIds).size;
  return `fetch spans, from:${from}, to:${to}
| filter span.kind == "server" and isNotNull(duration) and in(dt.smartscape.service, ${ids})
| makeTimeseries p95Ms=percentile(toDouble(duration) / 1000000.0, 95), samples=count(), interval:${interval}, by:{dt.smartscape.service}
| fields serviceId=toString(dt.smartscape.service), p95Ms, samples
| limit ${uniqueCount}`;
}

export function parseServiceLatencySeries(records: Record<string, unknown>[]): ServiceLatencySeries[] {
  return records.map(record => {
    const p95Ms = parseSeriesValues(record.p95Ms, "latency");
    const samples = parseSeriesValues(record.samples, "sample count");
    if (typeof record.serviceId !== "string" || !CLASSIC_ENTITY_ID.test(record.serviceId)
      || p95Ms.length !== samples.length)
      throw new Error("Service timeline query returned incomplete or invalid latency data.");
    return { serviceId: record.serviceId, p95Ms, samples };
  });
}

export function buildServiceCallQuery(serviceIds: string[], from: string, to: string, calleeIds: string[] = serviceIds): string {
  const ids = entityIds(serviceIds);
  if (calleeIds.some(id => !serviceIds.includes(id))) throw new Error("Callee services must belong to the selected service set.");
  const callees = entityIds(calleeIds);
  const interval = `from:${from}, to:${to}`;
  return `fetch spans, ${interval}
| filter span.kind == "client" and isNotNull(trace.id) and isNotNull(span.id) and in(dt.smartscape.service, ${ids})
| fields trace.id, clientSpanId=span.id, callerId=toString(dt.smartscape.service), callerName=coalesce(getNodeName(dt.smartscape.service), toString(dt.smartscape.service))
| join [fetch spans, ${interval}
| filter span.kind == "server" and isNotNull(trace.id) and isNotNull(span.parent_id) and in(dt.smartscape.service, ${callees})
| fields trace.id, parentSpanId=span.parent_id, calleeId=toString(dt.smartscape.service), calleeName=coalesce(getNodeName(dt.smartscape.service), toString(dt.smartscape.service)), failed=request.is_failed], on:{trace.id}
| filter clientSpanId == right.parentSpanId
| fieldsAdd calleeId=right.calleeId, calleeName=right.calleeName, failed=right.failed
| summarize calls=count(), observedRequests=countDistinct(trace.id), failures=countIf(failed == true), knownFailures=countIf(isNotNull(failed)), by:{callerId, callerName, calleeId, calleeName}
| join [fetch spans, ${interval}
| filter span.kind == "server" and isNotNull(trace.id) and in(dt.smartscape.service, ${ids})
| fields callerId=toString(dt.smartscape.service), trace.id
| summarize callerRequests=countDistinct(trace.id), by:{callerId}], on:{callerId}
| fields callerId, callerName, calleeId, calleeName, calls, observedRequests, failures, knownFailures, callerRequests=right.callerRequests
| sort failures desc, observedRequests desc, calls desc
| limit 201`;
}

export function parseServiceCalls(records: Record<string, unknown>[]): ServiceCallEvidence[] {
  return records.map(record => {
    const calls = count(record.calls);
    const callerRequests = count(record.callerRequests);
    const observedRequests = count(record.observedRequests);
    const failures = count(record.failures);
    const knownFailures = count(record.knownFailures);
    if (typeof record.callerId !== "string" || !CLASSIC_ENTITY_ID.test(record.callerId)
      || typeof record.calleeId !== "string" || !CLASSIC_ENTITY_ID.test(record.calleeId)
      || typeof record.callerName !== "string" || typeof record.calleeName !== "string"
      || calls === undefined || callerRequests === undefined || observedRequests === undefined
      || failures === undefined || knownFailures === undefined
      || calls === 0 || callerRequests === 0 || observedRequests === 0
      || observedRequests > callerRequests || observedRequests > calls
      || failures > knownFailures || knownFailures > calls)
      throw new Error("Service call query returned incomplete or invalid evidence.");
    return { callerId: record.callerId, callerName: record.callerName, calleeId: record.calleeId, calleeName: record.calleeName, calls, callerRequests, observedRequests, failures, knownFailures };
  });
}

export function buildServiceLatencyQuery(serviceIds: string[], from: string, to: string): string {
  const ids = entityIds(serviceIds);
  return `fetch spans, from:${from}, to:${to}
| filter span.kind == "server" and isNotNull(duration) and in(dt.smartscape.service, ${ids})
| summarize avgMs=avg(toDouble(duration)/1000000.0), p95Ms=percentile(toDouble(duration)/1000000.0, 95), spanCount=count(), by:{serviceId=toString(dt.smartscape.service), serviceName=coalesce(getNodeName(dt.smartscape.service), toString(dt.smartscape.service))}
| sort p95Ms desc
| limit 51`;
}

export function parseServiceLatency(records: Record<string, unknown>[]): ServiceLatencyEvidence[] {
  return records.flatMap(record => {
    const avgMs = finite(record.avgMs);
    const p95Ms = finite(record.p95Ms);
    if (typeof record.serviceId !== "string" || !CLASSIC_ENTITY_ID.test(record.serviceId)
      || typeof record.serviceName !== "string" || avgMs === undefined || p95Ms === undefined)
      return [];
    return [{ serviceId: record.serviceId, serviceName: record.serviceName, avgMs, p95Ms }];
  });
}

export function buildEntitySessionImpactQuery(entityType: "service" | "host", id: string, from: string, to: string): string {
  const field = entityType === "service" ? "dt.smartscape.service" : "dt.smartscape.host";
  const entity = entityId(id);
  return `fetch user.events, from:${from}, to:${to}
| filter characteristics.has_request == true and isNotNull(trace.id) and isNotNull(dt.rum.session.id)
| join [fetch spans, from:${from}, to:${to}
| filter ${field} == ${entity} and isNotNull(trace.id)
| summarize spanCount=count(), by:{trace.id}], on:{trace.id}, fields:{spanCount}
| summarize requests=count(), sessions=countDistinct(dt.rum.session.id), users=countDistinct(dt.rum.instance.id, precision:9)`;
}

export function parseEntitySessionImpact(records: Record<string, unknown>[]): SessionImpactEvidence | undefined {
  if (records.length !== 1) return undefined;
  const record = records[0];
  const requests = count(record.requests);
  const sessions = count(record.sessions);
  const users = count(record.users);
  if (requests === undefined || sessions === undefined || users === undefined) throw new Error("Trace-linked user query returned invalid counts.");
  return { requests, sessions, users };
}

export function relatedServiceIds(topology: RelatedEntity[], rootId: string): string[] {
  return [...new Set([rootId, ...topology.flatMap(edge => {
    if (!edge.neighbor.startsWith("SERVICE-")) return [];
    return [edge.neighbor];
  })])].filter(value => CLASSIC_ENTITY_ID.test(value));
}
