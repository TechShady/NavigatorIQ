import type { HeatMetricConfig } from "../types";
import { buildConversionCohortComparisonQuery, buildFrontendErrorCohortComparisonQuery, buildMobileErrorDetailQuery, buildMobileSessionDetailQuery, buildUserActionCohortQuery, resolveDqlTimeframeEnd } from "../queries";
import { isImpactTopologyRelationship, MAX_TOPOLOGY_NEIGHBORHOOD_BATCH_SIZE, parseRelatedEntities, topologyNeighborhoodQuery } from "../deepDiveContext";
import type { RelatedEntity } from "../deepDiveContext";
import {
  buildEntitySessionImpactQuery,
  buildHostProcessCpuQuery,
  buildServiceLatencyQuery,
  buildServiceLatencyTimelineQuery,
  buildServiceCallQuery,
  buildServiceTrafficTimelineQuery,
  buildServiceTrafficQuery,
  parseEntitySessionImpact,
  parseHostProcessCpu,
  parseImpactCohorts,
  parseServiceCalls,
  parseServiceLatency,
  parseServiceLatencySeries,
  parseServiceTraffic,
  parseServiceTrafficSeries,
  relatedServiceIds,
} from "../impactAnalysis";
import type { ImpactCohorts, ProcessCpuEvidence, ServiceCallEvidence, ServiceLatencyEvidence, ServiceLatencySeries, ServiceTrafficEvidence, ServiceTrafficSeries, SessionImpactEvidence } from "../impactAnalysis";
import { executeDetailQuery } from "./DqlDrillData";
import type { DetailQuery } from "./DqlDrillData";
import { databaseRowFilter, isBuiltInRowQuery } from "../constants";

export interface ImpactTarget {
  metric: HeatMetricConfig;
  heatMetrics: HeatMetricConfig[];
  row: string;
  value?: number;
  from: string;
  to: string;
  entityId?: string;
  entityName?: string;
  entityField?: string;
  dimensionField?: string;
  dimensionValue?: string;
  conversionCounts?: { converted: number; sessions: number };
  mobileSession?: boolean;
  mobileApp?: string;
  frontendApp?: string;
  errorFrontend?: string;
  errorType?: string | null;
  databaseServiceId?: string;
}

export type ImpactEvidence<T> =
  | { status: "available"; data: T; note?: string }
  | { status: "unavailable" | "error"; reason: string };

export interface ImpactTopology {
  edges: (RelatedEntity & { depth: number })[];
  maxHops: number;
  maxEdges: number;
  edgeBudgetReached: boolean;
  unexpandedFrontier: boolean;
}

export interface MobileImpact {
  kind: "sessions" | "errors";
  sessions: number;
  errors?: number;
  errorCoverage?: number;
  crashes?: number;
  crashCoverage?: number;
  events?: number;
  users?: number;
}

export interface FrontendIdentity {
  entityId: string;
  events: number;
  missing: number;
}

export interface ImpactData {
  entityId?: string;
  mobileIdentity?: FrontendIdentity;
  frontendIdentity?: FrontendIdentity;
  databaseServices?: ImpactEvidence<{ services: { id: string; name: string; spans: number }[]; truncated: boolean }>;
  topology: ImpactEvidence<ImpactTopology>;
  processes: ImpactEvidence<ProcessCpuEvidence[]>;
  serviceTraffic: ImpactEvidence<ServiceTrafficEvidence[]>;
  serviceLatency: ImpactEvidence<ServiceLatencyEvidence[]>;
  serviceCalls: ImpactEvidence<ServiceCallEvidence[]>;
  sessions: ImpactEvidence<SessionImpactEvidence>;
  mobile: ImpactEvidence<MobileImpact>;
  cohorts: ImpactEvidence<ImpactCohorts>;
}

export interface ImpactHopTrends {
  interval: string;
  startMs: number;
  endMs: number;
  traffic: ImpactEvidence<ServiceTrafficSeries[]>;
  latency: ImpactEvidence<ServiceLatencySeries[]>;
}

const unavailable = <T,>(reason: string): ImpactEvidence<T> => ({ status: "unavailable", reason });
export const DEFAULT_IMPACT_HOPS = 3;
export const MAX_IMPACT_HOPS = 8;
export const MAX_IMPACT_TOPOLOGY_EDGES = 500;

export async function fetchServiceCalls(serviceIds: string[], from: string, to: string, execute: DetailQuery = executeDetailQuery): Promise<ServiceCallEvidence[]> {
  let attempts = 0;
  const load = async (callees: string[]): Promise<ServiceCallEvidence[]> => {
    if (++attempts > 255) throw new Error("Trace-observed service calls exceeded the join retry limit; narrow the timeframe or topology.");
    try {
      return parseServiceCalls(await execute(buildServiceCallQuery(serviceIds, from, to, callees), true));
    } catch (error: unknown) {
      const errorType = error && typeof error === "object" && "errorType" in error ? String(error.errorType) : "";
      const message = error instanceof Error ? error.message : String(error);
      if (!/JOIN_RIGHT_TABLE_SIZE/i.test(`${errorType} ${message}`)) throw error;
      if (callees.length === 1) throw new Error("Trace-observed service calls exceed the join size limit for one service. Narrow the timeframe and retry.");
      const middle = Math.floor(callees.length / 2);
      const first = await load(callees.slice(0, middle));
      const second = await load(callees.slice(middle));
      return [...first, ...second]
        .sort((a, b) => b.failures - a.failures || b.observedRequests - a.observedRequests || b.calls - a.calls)
        .slice(0, 201);
    }
  };
  return load([...new Set(serviceIds)]);
}

async function loadEvidence<T>(load: () => Promise<T>): Promise<ImpactEvidence<T>> {
  try {
    const data = await load();
    return { status: "available", data };
  } catch (error) {
    return { status: "error", reason: error instanceof Error ? error.message : String(error) };
  }
}

export async function traverseImpactTopology(
  entityId: string,
  loadNeighborhood: (entityIds: string[]) => Promise<RelatedEntity[]>,
  requestedMaxHops = DEFAULT_IMPACT_HOPS,
): Promise<ImpactTopology> {
  const maxHops = Math.max(1, Math.min(MAX_IMPACT_HOPS, Math.floor(requestedMaxHops)));
  const visited = new Set([entityId]);
  const edges = new Map<string, RelatedEntity & { depth: number }>();
  let currentDepth = 1;
  let currentFrontier = [entityId];
  let edgeBudgetReached = false;
  let unexpandedFrontier = false;
  while (currentFrontier.length && currentDepth <= maxHops && !edgeBudgetReached) {
    const next = new Set<string>();
    for (let offset = 0; offset < currentFrontier.length; offset += MAX_TOPOLOGY_NEIGHBORHOOD_BATCH_SIZE) {
      const current = currentFrontier.slice(offset, offset + MAX_TOPOLOGY_NEIGHBORHOOD_BATCH_SIZE);
      const fetchedEdges = await loadNeighborhood(current);
      const levelEdges = fetchedEdges.filter(isImpactTopologyRelationship).sort((a, b) =>
        (a.relationship === "calls" ? 0 : a.relationship === "runs_on" ? 1 : 2)
        - (b.relationship === "calls" ? 0 : b.relationship === "runs_on" ? 1 : 2));
      for (const edge of levelEdges) {
        if (!/^[A-Z0-9_]+-[0-9A-Fa-f]{16}$/.test(edge.source) || !/^[A-Z0-9_]+-[0-9A-Fa-f]{16}$/.test(edge.target)
          || !/^[A-Z0-9_]+-[0-9A-Fa-f]{16}$/.test(edge.neighbor))
          throw new Error("Smartscape returned an invalid entity identity.");
        const key = `${edge.source}\u0000${edge.target}\u0000${edge.relationship}`;
        if (!edges.has(key) && edges.size >= MAX_IMPACT_TOPOLOGY_EDGES) {
          edgeBudgetReached = true;
          break;
        }
        if (!edges.has(key)) edges.set(key, { ...edge, depth: currentDepth });
        if (!visited.has(edge.neighbor) && /^[A-Z0-9_]+-[0-9A-Fa-f]{16}$/.test(edge.neighbor)) {
          visited.add(edge.neighbor);
          next.add(edge.neighbor);
        }
      }
      if (fetchedEdges.length > MAX_IMPACT_TOPOLOGY_EDGES) edgeBudgetReached = true;
      if (edgeBudgetReached) break;
    }
    if (edgeBudgetReached) break;
    if (currentDepth === maxHops && next.size > 0) {
      unexpandedFrontier = true;
      break;
    }
    currentFrontier = [...next];
    currentDepth++;
  }
  return {
    edges: [...edges.values()],
    maxHops,
    maxEdges: MAX_IMPACT_TOPOLOGY_EDGES,
    edgeBudgetReached,
    unexpandedFrontier,
  };
}

async function fetchTopology(entityId: string, startMs: number, endMs: number, maxHops: number, execute: DetailQuery): Promise<ImpactTopology> {
  return traverseImpactTopology(entityId, async entityIds => {
    const records = await execute(topologyNeighborhoodQuery(entityIds, startMs, endMs), true);
    return parseRelatedEntities(records);
  }, maxHops);
}

export function chooseImpactTimelineInterval(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error("A valid timeframe is required for hop trends.");
  if (durationMs <= 6 * 60 * 60 * 1000) return "5m";
  if (durationMs <= 2 * 24 * 60 * 60 * 1000) return "1h";
  if (durationMs <= 14 * 24 * 60 * 60 * 1000) return "6h";
  return "1d";
}

export async function fetchImpactHopTrends(from: string, to: string, serviceIds: string[], execute: DetailQuery = executeDetailQuery): Promise<ImpactHopTrends> {
  const now = Date.now();
  const startMs = resolveDqlTimeframeEnd(from, now);
  const endMs = resolveDqlTimeframeEnd(to, now);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs)
    throw new Error("The selected timeframe could not be resolved for hop trends.");
  const interval = chooseImpactTimelineInterval(endMs - startMs);
  const ids = [...new Set(serviceIds)];
  if (!ids.length) {
    const reason = "No representative service entities are available for hop trend queries.";
    return {
      interval, startMs, endMs,
      traffic: unavailable<ServiceTrafficSeries[]>(reason),
      latency: unavailable<ServiceLatencySeries[]>(reason),
    };
  }
  const [traffic, latency] = await Promise.all([
    loadEvidence(async () => parseServiceTrafficSeries(await execute(
      buildServiceTrafficTimelineQuery(ids, from, to, interval), true,
    ))),
    loadEvidence(async () => parseServiceLatencySeries(await execute(
      buildServiceLatencyTimelineQuery(ids, from, to, interval), true,
    ))),
  ]);
  return { interval, startMs, endMs, traffic, latency };
}

function firstConversionMetric(metrics: HeatMetricConfig[]): HeatMetricConfig | undefined {
  return metrics.find(metric => /conversion/i.test(metric.label) && metric.dqlQuery?.trim() && !metric.drilldownQuery?.trim());
}

function configuredAovMetric(metrics: HeatMetricConfig[]): HeatMetricConfig | undefined {
  return metrics.find(metric => /conversion/i.test(metric.label)
    && typeof metric.averageOrderValue === "number" && metric.averageOrderValue > 0
    && /^[A-Za-z]{3}$/.test(metric.averageOrderValueCurrency?.trim() ?? ""));
}

function isFrontendErrorMetric(metric: HeatMetricConfig): boolean {
  return metric.metricKey === "dt.frontend.error.count" || metric.metricKey === "dt.rum.error.count";
}

async function fetchMobileImpact(target: ImpactTarget, execute: DetailQuery): Promise<MobileImpact> {
  if (target.errorFrontend !== undefined && target.errorType !== undefined) {
    const records = await execute(buildMobileErrorDetailQuery(target.errorFrontend, target.errorType, target.from, target.to, "impact"), true);
    const record = records[0];
    if (!record) return { kind: "errors", events: 0, sessions: 0, users: 0 };
    const events = Number(record.events), sessions = Number(record.sessions), users = Number(record.users);
    if (![events, sessions, users].every(value => Number.isSafeInteger(value) && value >= 0))
      throw new Error("Error impact query returned invalid counts.");
    return { kind: "errors", events, sessions, users };
  }
  const records = await execute(buildMobileSessionDetailQuery(target.mobileApp ?? target.row, target.from, target.to, "impact"), true);
  const record = records[0];
  if (!record) throw new Error("Session impact query returned no aggregate record.");
  const sessions = Number(record.sessions), errors = Number(record.errors), errorCoverage = Number(record.errorCoverage);
  const crashes = Number(record.crashes), crashCoverage = Number(record.crashCoverage);
  if (![sessions, errors, errorCoverage, crashes, crashCoverage].every(value => Number.isSafeInteger(value) && value >= 0)
    || errors > errorCoverage || crashes > crashCoverage || errorCoverage > sessions || crashCoverage > sessions)
    throw new Error("Session impact query returned invalid counts or coverage.");
  return { kind: "sessions", sessions, errors, errorCoverage, crashes, crashCoverage };
}

export function mobileFrontendIdentityQuery(frontend: string, from: string, to: string): string {
  return `fetch user.events, from:${from}, to:${to}
| filter (frontend.type == "mobile" or dt.rum.application.type == "mobile") and frontend.name == ${JSON.stringify(frontend)}
| summarize entityId=takeFirst(toString(dt.smartscape.frontend)), entityCount=countDistinctExact(dt.smartscape.frontend), missing=countIf(isNull(dt.smartscape.frontend)), events=count()`;
}

export function webFrontendIdentityQuery(frontend: string, from: string, to: string): string {
  return `fetch user.events, from:${from}, to:${to}
| filter frontend.name == ${JSON.stringify(frontend)} and startsWith(toString(dt.rum.application.entity), "APPLICATION-") and dt.rum.user_type != "synthetic" and isNotNull(dt.rum.user_type)
| summarize entityId=takeFirst(toString(dt.smartscape.frontend)), entityCount=countDistinctExact(dt.smartscape.frontend), missing=countIf(isNull(dt.smartscape.frontend)), events=count()`;
}

export function parseFrontendIdentity(records: Record<string, unknown>[], kind: "mobile" | "web"): FrontendIdentity {
  if (records.length === 0) throw new Error(`No ${kind} events were found for this app in the selected timeframe; its frontend identity cannot be verified.`);
  const record = records.length === 1 ? records[0] : undefined;
  const count = (value: unknown) => {
    if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value.trim()))) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
  };
  const events = count(record?.events), entityCount = count(record?.entityCount), missing = count(record?.missing);
  if (!record || events === undefined || entityCount === undefined || missing === undefined || missing > events || entityCount > events - missing)
    throw new Error(`${kind === "mobile" ? "Mobile" : "Web"} frontend identity query returned invalid evidence.`);
  if (events === 0) throw new Error(`No ${kind} events were found for this app in the selected timeframe; its frontend identity cannot be verified.`);
  if (entityCount !== 1 || typeof record.entityId !== "string" || !/^FRONTEND-[0-9A-Fa-f]{16}$/.test(record.entityId))
    throw new Error(`${kind === "mobile" ? "Mobile" : "Web"} events do not identify exactly one frontend for this app; blast radius cannot be attributed safely.`);
  return { entityId: record.entityId, events, missing };
}

export function databaseCallingServicesQuery(row: string, from: string, to: string): string {
  return `fetch spans, from:${from}, to:${to}
| filter ${databaseRowFilter(row)} and isNotNull(dt.smartscape.service)
| summarize spans=count(), name=takeAny(dt.service.name), by:{id=toString(dt.smartscape.service)}
| sort spans desc, id asc
| limit 26`;
}

export function parseDatabaseCallingServices(records: Record<string, unknown>[]): { services: { id: string; name: string; spans: number }[]; truncated: boolean } {
  const seen = new Set<string>();
  const services = records.map(record => {
    const spans = typeof record.spans === "number" || (typeof record.spans === "string" && /^\d+$/.test(record.spans.trim())) ? Number(record.spans) : NaN;
    if (typeof record.id !== "string" || !/^SERVICE-[0-9A-Fa-f]{16}$/.test(record.id)
      || seen.has(record.id) || !Number.isSafeInteger(spans) || spans <= 0
      || (record.name != null && typeof record.name !== "string")) throw new Error("Database caller query returned invalid service evidence.");
    seen.add(record.id);
    return { id: record.id, name: typeof record.name === "string" && record.name ? record.name : record.id, spans };
  });
  return { services: services.slice(0, 25), truncated: services.length > 25 };
}

export async function fetchImpactData(target: ImpactTarget, maxHops = DEFAULT_IMPACT_HOPS, execute: DetailQuery = executeDetailQuery): Promise<ImpactData> {
  const noIdentity = unavailable<ImpactTopology>("No verified entity ID is available; names and configured labels are not treated as entity identities.");
  const mobileApp = target.mobileApp ?? target.errorFrontend ?? (target.mobileSession ? target.row : undefined);
  const frontendApp = mobileApp ? undefined : target.frontendApp;
  let entityId = target.entityId;
  let mobileIdentity: FrontendIdentity | undefined;
  let frontendIdentity: FrontendIdentity | undefined;
  let databaseServices: ImpactData["databaseServices"];
  let entityField = target.entityField;
  const now = Date.now();
  const startMs = resolveDqlTimeframeEnd(target.from, now);
  const endMs = resolveDqlTimeframeEnd(target.to, now);
  let topology: ImpactEvidence<ImpactTopology> = noIdentity;
  if (Number.isFinite(startMs) && Number.isFinite(endMs) && startMs < endMs) {
    if (!entityId && isBuiltInRowQuery(target.metric, "dba")) {
      databaseServices = await loadEvidence(async () => parseDatabaseCallingServices(await execute(
        databaseCallingServicesQuery(target.row, target.from, target.to), true,
      )));
      if (databaseServices.status === "available") {
        const services = databaseServices.data.services;
        const selected = target.databaseServiceId ? services.find(service => service.id === target.databaseServiceId) : services[0];
        if (selected) {
          entityId = selected.id;
          entityField = "dt.smartscape.service";
        } else {
          topology = unavailable(target.databaseServiceId ? "The selected calling service is no longer present in the database span results." : "No database spans with verified calling-service IDs were returned for this row and timeframe.");
        }
      } else topology = { status: databaseServices.status, reason: databaseServices.reason };
    }
    if (!entityId && mobileApp) {
      const identity = await loadEvidence(async () => parseFrontendIdentity(await execute(
        mobileFrontendIdentityQuery(mobileApp, target.from, target.to), true,
      ), "mobile"));
      if (identity.status === "available") {
        mobileIdentity = identity.data;
        entityId = identity.data.entityId;
      }
      else topology = { status: identity.status, reason: identity.reason };
    }
    if (!entityId && frontendApp) {
      const identity = await loadEvidence(async () => parseFrontendIdentity(await execute(
        webFrontendIdentityQuery(frontendApp, target.from, target.to), true,
      ), "web"));
      if (identity.status === "available") {
        frontendIdentity = identity.data;
        entityId = identity.data.entityId;
      } else topology = { status: identity.status, reason: identity.reason };
    }
    if (entityId && entityField?.startsWith("dt.entity.")) {
      topology = unavailable("Smartscape topology requires a Smartscape identity; this row has a classic entity ID.");
    } else if (entityId) {
      const verifiedId = entityId;
      topology = await loadEvidence(() => fetchTopology(verifiedId, startMs, endMs, maxHops, execute));
    }
  } else if (mobileApp || frontendApp) topology = unavailable("The selected timeframe is invalid; frontend topology cannot be analyzed.");

  const conversionMetric = target.metric.dqlQuery?.trim() && /conversion/i.test(target.metric.label)
    ? target.metric
    : firstConversionMetric(target.heatMetrics);
  const conversionCounts = target.conversionCounts;
  const cohortQuery = conversionCounts && conversionMetric
    ? buildConversionCohortComparisonQuery(conversionMetric, target.metric.dimensionConfig?.dimensions ?? "", target.row, target.from, target.to)
    : conversionMetric && isFrontendErrorMetric(target.metric)
      ? buildFrontendErrorCohortComparisonQuery(target.metric, conversionMetric, target.dimensionField, target.dimensionValue, target.from, target.to)
    : conversionMetric
      ? buildUserActionCohortQuery(target.metric, conversionMetric, target.dimensionField, target.dimensionValue, target.from, target.to)
      : undefined;
  const cohortsPromise: Promise<ImpactEvidence<ImpactCohorts>> = cohortQuery
    ? loadEvidence(async () => {
      const result = parseImpactCohorts(await execute(cohortQuery, true));
      if (!result) throw new Error("Conversion cohort query returned incomplete or invalid counts.");
      return result;
    })
    : Promise.resolve(conversionCounts || target.metric.metricKey === "dt.frontend.user_action.duration" || isFrontendErrorMetric(target.metric)
      ? unavailable<ImpactCohorts>("A supported conversion query and compatible application or page breakdown are required for this comparison.")
      : unavailable<ImpactCohorts>("This metric does not expose a comparable session conversion cohort."));

  const isMobile = Boolean(mobileApp);
  const mobilePromise: Promise<ImpactEvidence<MobileImpact>> = isMobile
    ? loadEvidence(() => fetchMobileImpact(target, execute))
    : Promise.resolve(unavailable<MobileImpact>("This row is not a mobile session or error breakdown."));

  const topologyEdges = topology.status === "available" ? topology.data.edges : [];
  const serviceEntity = entityField === "dt.smartscape.service";
  const hostEntity = entityField === "dt.smartscape.host";
  const serviceIds = entityId && (serviceEntity || hostEntity || Boolean(mobileApp || frontendApp))
    ? relatedServiceIds(topologyEdges, entityId).filter(id => (!mobileApp && !frontendApp && !hostEntity) || id.startsWith("SERVICE-"))
    : [];
  const serviceUnavailableReason = hostEntity
    ? "No verified Smartscape-linked service IDs were available for this host."
    : "Service request metrics are available only for a verified service entity.";
  const serviceTrafficPromise: Promise<ImpactEvidence<ServiceTrafficEvidence[]>> = serviceIds.length
    ? loadEvidence(async () => parseServiceTraffic(await execute(buildServiceTrafficQuery(serviceIds, target.from, target.to), true)))
    : Promise.resolve(unavailable<ServiceTrafficEvidence[]>(serviceUnavailableReason));
  const serviceLatencyPromise: Promise<ImpactEvidence<ServiceLatencyEvidence[]>> = serviceIds.length
    ? loadEvidence(async () => parseServiceLatency(await execute(buildServiceLatencyQuery(serviceIds, target.from, target.to), true)))
    : Promise.resolve(unavailable<ServiceLatencyEvidence[]>(serviceUnavailableReason));
  const serviceCallsPromise: Promise<ImpactEvidence<ServiceCallEvidence[]>> = serviceIds.length
    ? loadEvidence(() => fetchServiceCalls(serviceIds, target.from, target.to, execute))
    : Promise.resolve(unavailable<ServiceCallEvidence[]>(hostEntity ? "Trace-linked service calls require a Smartscape-linked service for this host." : "Trace-linked service calls are available only for a verified service entity."));

  const processesPromise: Promise<ImpactEvidence<ProcessCpuEvidence[]>> = entityId && hostEntity
    ? loadEvidence(async () => parseHostProcessCpu(await execute(buildHostProcessCpuQuery(entityId, target.from, target.to), true)))
    : Promise.resolve(unavailable<ProcessCpuEvidence[]>("Process CPU attribution is available only for a verified host entity."));

  const sessionEntityType = entityField === "dt.smartscape.service" ? "service" : entityField === "dt.smartscape.host" ? "host" : undefined;
  const sessionsPromise: Promise<ImpactEvidence<SessionImpactEvidence>> = entityId && sessionEntityType
    ? loadEvidence(async () => {
      const records = await execute(buildEntitySessionImpactQuery(sessionEntityType, entityId, target.from, target.to), true);
      const result = parseEntitySessionImpact(records);
      if (!result) throw new Error("Trace-linked user query returned no aggregate record.");
      return result;
    })
    : Promise.resolve(unavailable<SessionImpactEvidence>("Affected sessions require verified service/host identity and trace-linked RUM requests."));

  const [cohorts, mobile, serviceTraffic, serviceLatency, serviceCalls, processes, sessions] = await Promise.all([
    cohortsPromise,
    mobilePromise,
    serviceTrafficPromise,
    serviceLatencyPromise,
    serviceCallsPromise,
    processesPromise,
    sessionsPromise,
  ]);

  return { entityId, mobileIdentity, frontendIdentity, databaseServices, topology, processes, serviceTraffic, serviceLatency, serviceCalls, sessions, mobile, cohorts };
}

export function getImpactAovMetric(target: ImpactTarget): HeatMetricConfig | undefined {
  if (/conversion/i.test(target.metric.label) && target.metric.averageOrderValue !== undefined) return target.metric;
  return configuredAovMetric(target.heatMetrics);
}
