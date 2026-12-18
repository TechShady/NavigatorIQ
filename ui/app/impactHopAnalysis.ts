import type { RelatedEntity } from "./deepDiveContext";
import type { ServiceCallEvidence, ServiceLatencySeries, ServiceTrafficEvidence, ServiceTrafficSeries } from "./impactAnalysis";

export interface HopSummary {
  depth: number;
  entityCount: number;
  serviceCount: number;
  relationshipCount: number;
  observedCallPaths: number;
  measuredRequests: number;
  measuredFailures: number;
  measuredFailureRate: number | null;
  bestTraceCoverage: number | null;
}

export interface RankedImpactCall extends ServiceCallEvidence {
  hop: number;
  traceCoverage: number;
  traceFailureRate: number | null;
  serviceFailureRate: number | null;
}

export interface HopTrafficSeries {
  depth: number;
  requests: (number | null)[];
  failures: (number | null)[];
  failureRate: (number | null)[];
}

export function getImpactHopDepths(rootId: string, edges: RelatedEntity[]): Map<string, number> {
  const adjacency = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    adjacency.set(edge.source, new Set([...(adjacency.get(edge.source) ?? []), edge.target]));
    adjacency.set(edge.target, new Set([...(adjacency.get(edge.target) ?? []), edge.source]));
  }
  const depths = new Map([[rootId, 0]]);
  const queue = [rootId];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const nodeId = queue[cursor];
    const nextDepth = (depths.get(nodeId) ?? 0) + 1;
    for (const neighbor of adjacency.get(nodeId) ?? []) {
      if (depths.has(neighbor)) continue;
      depths.set(neighbor, nextDepth);
      queue.push(neighbor);
    }
  }
  return depths;
}

export function summarizeImpactHops(
  rootId: string,
  edges: (RelatedEntity & { depth: number })[],
  calls: ServiceCallEvidence[],
  traffic: ServiceTrafficEvidence[],
): HopSummary[] {
  const depths = getImpactHopDepths(rootId, edges);
  const maxDepth = Math.max(0, ...depths.values());
  const trafficById = new Map(traffic.map(item => [item.serviceId, item]));
  const summaries: HopSummary[] = [];
  for (let depth = 1; depth <= maxDepth; depth++) {
    const nodeIds = [...depths].filter(([, nodeDepth]) => nodeDepth === depth).map(([id]) => id);
    const nodeSet = new Set(nodeIds);
    const callPaths = calls.filter(call => {
      const callerDepth = depths.get(call.callerId);
      const calleeDepth = depths.get(call.calleeId);
      return callerDepth !== undefined && calleeDepth !== undefined
        && Math.max(callerDepth, calleeDepth) === depth
        && (callerDepth !== calleeDepth || depth === 1);
    });
    const services = nodeIds.map(id => trafficById.get(id)).filter((item): item is ServiceTrafficEvidence => Boolean(item));
    const measuredRequests = services.reduce((total, item) => total + item.requests, 0);
    const measuredFailures = services.reduce((total, item) => total + item.failures, 0);
    const coverages = callPaths.filter(call => call.callerRequests > 0).map(call => call.observedRequests / call.callerRequests);
    summaries.push({
      depth,
      entityCount: nodeIds.length,
      serviceCount: nodeIds.filter(id => id.startsWith("SERVICE-")).length,
      relationshipCount: edges.filter(edge => nodeSet.has(edge.source) || nodeSet.has(edge.target))
        .filter(edge => Math.max(depths.get(edge.source) ?? 0, depths.get(edge.target) ?? 0) === depth).length,
      observedCallPaths: callPaths.length,
      measuredRequests,
      measuredFailures,
      measuredFailureRate: measuredRequests > 0 ? measuredFailures / measuredRequests : null,
      bestTraceCoverage: coverages.length ? Math.max(...coverages) : null,
    });
  }
  return summaries;
}

export function rankImpactServiceCalls(
  rootId: string,
  edges: RelatedEntity[],
  calls: ServiceCallEvidence[],
  traffic: ServiceTrafficEvidence[],
): RankedImpactCall[] {
  const depths = getImpactHopDepths(rootId, edges);
  const trafficById = new Map(traffic.map(item => [item.serviceId, item]));
  return calls.flatMap(call => {
    const callerDepth = depths.get(call.callerId);
    const calleeDepth = depths.get(call.calleeId);
    if (callerDepth === undefined || calleeDepth === undefined) return [];
    const service = trafficById.get(call.calleeId);
    return [{
      ...call,
      hop: Math.max(callerDepth, calleeDepth),
      traceCoverage: call.callerRequests > 0 ? call.observedRequests / call.callerRequests : 0,
      traceFailureRate: call.knownFailures > 0 ? call.failures / call.knownFailures : null,
      serviceFailureRate: service && service.requests > 0 ? service.failures / service.requests : null,
    }];
  }).sort((a, b) => b.failures - a.failures
    || (b.traceFailureRate ?? -1) - (a.traceFailureRate ?? -1)
    || b.observedRequests - a.observedRequests
    || a.callerName.localeCompare(b.callerName)
    || a.calleeName.localeCompare(b.calleeName));
}

export function aggregateImpactHopTraffic(
  rootId: string,
  edges: RelatedEntity[],
  series: ServiceTrafficSeries[],
): HopTrafficSeries[] {
  const depths = getImpactHopDepths(rootId, edges);
  const byHop = new Map<number, ServiceTrafficSeries[]>();
  for (const item of series) {
    const depth = depths.get(item.serviceId);
    if (depth === undefined || depth === 0) continue;
    byHop.set(depth, [...(byHop.get(depth) ?? []), item]);
  }
  return [...byHop].sort(([a], [b]) => a - b).map(([depth, items]) => {
    const length = Math.max(0, ...items.map(item => Math.min(item.requests.length, item.failures.length)));
    const requests: (number | null)[] = [];
    const failures: (number | null)[] = [];
    const failureRate: (number | null)[] = [];
    for (let index = 0; index < length; index++) {
      const requestValues = items.map(item => item.requests[index]).filter((value): value is number => value !== null && Number.isFinite(value));
      const comparableItems = items.filter(item => {
        const request = item.requests[index], failure = item.failures[index];
        return request !== null && Number.isFinite(request) && failure !== null && Number.isFinite(failure);
      });
      const failureValues = comparableItems.map(item => item.failures[index]).filter((value): value is number => value !== null && Number.isFinite(value));
      const totalRequests = requestValues.length ? requestValues.reduce((sum, value) => sum + value, 0) : null;
      const totalFailures = failureValues.length ? failureValues.reduce((sum, value) => sum + value, 0) : null;
      const comparableRequests = comparableItems.reduce((sum, item) => sum + (item.requests[index] ?? 0), 0);
      requests.push(totalRequests);
      failures.push(totalFailures);
      failureRate.push(comparableRequests > 0 && totalFailures !== null ? totalFailures / comparableRequests : null);
    }
    return { depth, requests, failures, failureRate };
  });
}

export function eligibleP95Latency(series: ServiceLatencySeries, minSamples = 20): (number | null)[] {
  return series.p95Ms.map((value, index) => {
    const samples = series.samples[index];
    return value !== null && Number.isFinite(value) && samples !== null && Number.isFinite(samples) && samples >= minSamples
      ? value
      : null;
  });
}
