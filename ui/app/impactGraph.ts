import type { RelatedEntity } from "./deepDiveContext";
import type { ServiceCallEvidence, ServiceLatencyEvidence, ServiceTrafficEvidence } from "./impactAnalysis";

export interface ImpactGraphNode {
  id: string;
  name: string;
  depth: number;
  x: number;
  y: number;
  callCoverage?: number;
  failureRate?: number;
  avgResponseTimeMs?: number;
  p95ResponseTimeMs?: number;
}

export interface ImpactGraphModel {
  nodes: ImpactGraphNode[];
  edges: (RelatedEntity & { depth: number })[];
  totalRelatedNodes: number;
  shownRelatedNodes: number;
  totalRelatedEdges: number;
  shownRelatedEdges: number;
}

const CHART_WIDTH = 800;
const CHART_HEIGHT = 420;
const MAX_RELATED_NODES = 18;
const MAX_RENDERED_EDGES = 36;

type ImpactEdge = RelatedEntity & { depth: number };

function edgeKey(edge: ImpactEdge): string {
  return `${edge.source}\u0000${edge.target}\u0000${edge.relationship}`;
}

function edgeScore(
  edge: ImpactEdge,
  calls: ServiceCallEvidence[],
  traffic: Map<string, ServiceTrafficEvidence>,
): number {
  let score = edge.relationship === "calls" ? 100
    : edge.relationship === "runs_on" ? 45
      : 25;
  const call = calls.find(item => item.callerId === edge.source && item.calleeId === edge.target
    || item.callerId === edge.target && item.calleeId === edge.source);
  if (call) {
    score += 60 * call.observedRequests / Math.max(1, call.callerRequests);
    score += call.knownFailures ? 80 * call.failures / call.knownFailures : 0;
    score += Math.log10(1 + call.calls) * 4;
  }
  for (const id of [edge.source, edge.target]) {
    const service = traffic.get(id);
    if (service?.requests) {
      score += 60 * service.failures / service.requests;
      score += Math.log10(1 + service.requests);
    }
  }
  return score - edge.depth * 2;
}

export function buildImpactGraphModel(
  edges: (RelatedEntity & { depth: number })[],
  rootId: string,
  rootName: string,
  signals: { serviceCalls?: ServiceCallEvidence[]; serviceTraffic?: ServiceTrafficEvidence[]; serviceLatency?: ServiceLatencyEvidence[] } = {},
): ImpactGraphModel {
  if (!rootId) throw new Error("A verified entity ID is required to build the blast-radius chart.");
  const nodes = new Map<string, { id: string; name: string; depth: number }>();
  const addNode = (id: string, name: string, depth: number) => {
    const current = nodes.get(id);
    if (!current) {
      nodes.set(id, { id, name: name || id, depth });
      return;
    }
    if (depth < current.depth) current.depth = depth;
    if (current.name === current.id && name) current.name = name;
  };
  addNode(rootId, rootName || rootId, 0);

  for (const edge of edges) {
    if (!Number.isSafeInteger(edge.depth) || edge.depth < 1 || (edge.neighbor !== edge.source && edge.neighbor !== edge.target))
      throw new Error("Smartscape returned an invalid hop relationship for the blast-radius chart.");
    addNode(edge.source, edge.neighbor === edge.source ? edge.name : edge.source, edge.depth);
    addNode(edge.target, edge.neighbor === edge.target ? edge.name : edge.target, edge.depth);
  }

  const trafficById = new Map((signals.serviceTraffic ?? []).map(service => [service.serviceId, service]));
  const adjacency = new Map<string, ImpactEdge[]>();
  const edgeScores = new Map<string, number>();
  for (const edge of edges) {
    adjacency.set(edge.source, [...(adjacency.get(edge.source) ?? []), edge]);
    adjacency.set(edge.target, [...(adjacency.get(edge.target) ?? []), edge]);
    edgeScores.set(edgeKey(edge), edgeScore(edge, signals.serviceCalls ?? [], trafficById));
  }

  const depthById = new Map([[rootId, 0]]);
  const parentEdgeById = new Map<string, ImpactEdge>();
  const queue = [rootId];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor];
    const adjacent = [...(adjacency.get(id) ?? [])].sort((a, b) =>
      (edgeScores.get(edgeKey(b)) ?? 0) - (edgeScores.get(edgeKey(a)) ?? 0));
    for (const edge of adjacent) {
      const neighbor = edge.source === id ? edge.target : edge.source;
      if (depthById.has(neighbor)) continue;
      depthById.set(neighbor, (depthById.get(id) ?? 0) + 1);
      parentEdgeById.set(neighbor, edge);
      queue.push(neighbor);
    }
  }

  for (const node of nodes.values()) node.depth = depthById.get(node.id) ?? node.depth;
  const related = [...nodes.values()].filter(node => node.depth > 0 && depthById.has(node.id));
  const nodeScore = (node: typeof related[number]) => Math.max(0, ...(adjacency.get(node.id) ?? []).map(edge => edgeScores.get(edgeKey(edge)) ?? 0));
  const candidates = [...related].sort((a, b) =>
    nodeScore(b) - nodeScore(a) || a.depth - b.depth || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const selected = new Map<string, typeof related[number]>();
  const selectedPathEdges = new Set<string>();
  const addPath = (node: typeof related[number]): boolean => {
    const path: ImpactEdge[] = [];
    let current = node.id;
    while (current !== rootId) {
      const edge = parentEdgeById.get(current);
      if (!edge) return false;
      path.push(edge);
      current = edge.source === current ? edge.target : edge.source;
    }
    const pathNodes = new Set(path.flatMap(edge => [edge.source, edge.target]).filter(id => id !== rootId));
    const newNodes = [...pathNodes].filter(id => !selected.has(id));
    if (selected.size + newNodes.length > MAX_RELATED_NODES) return false;
    for (const id of pathNodes) {
      const candidate = nodes.get(id);
      if (candidate) selected.set(id, candidate);
    }
    for (const edge of path) selectedPathEdges.add(edgeKey(edge));
    return true;
  };
  const depthCandidates = new Map<number, typeof related[number]>();
  for (const candidate of candidates) {
    if (!depthCandidates.has(candidate.depth)) depthCandidates.set(candidate.depth, candidate);
  }
  for (const candidate of [...depthCandidates.values()].sort((a, b) => a.depth - b.depth)) addPath(candidate);
  for (const candidate of candidates) {
    if (selected.size >= MAX_RELATED_NODES) break;
    addPath(candidate);
  }

  const shown = [...selected.values()].sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const visibleIds = new Set([rootId, ...shown.map(node => node.id)]);
  const eligibleEdges = edges.filter(edge => visibleIds.has(edge.source) && visibleIds.has(edge.target));
  const pathEdges = eligibleEdges.filter(edge => selectedPathEdges.has(edgeKey(edge)));
  const rankedEdges = [...eligibleEdges].sort((a, b) =>
    (edgeScores.get(edgeKey(b)) ?? 0) - (edgeScores.get(edgeKey(a)) ?? 0) || a.depth - b.depth);
  const selectedEdges = [...pathEdges];
  const selectedEdgeKeys = new Set(selectedEdges.map(edgeKey));
  for (const edge of rankedEdges) {
    if (selectedEdges.length >= MAX_RENDERED_EDGES) break;
    if (selectedEdgeKeys.has(edgeKey(edge))) continue;
    selectedEdges.push(edge);
    selectedEdgeKeys.add(edgeKey(edge));
  }

  const callsByCallee = new Map<string, number>();
  for (const call of signals.serviceCalls ?? []) {
    if (call.callerId === rootId && call.callerRequests > 0)
      callsByCallee.set(call.calleeId, call.observedRequests / call.callerRequests);
  }
  const failuresByService = new Map<string, number>();
  for (const service of signals.serviceTraffic ?? []) {
    if (service.requests > 0) failuresByService.set(service.serviceId, service.failures / service.requests);
  }
  const latencyById = new Map((signals.serviceLatency ?? []).map(s => [s.serviceId, s]));
  const positioned: ImpactGraphNode[] = [{
    ...nodes.get(rootId)!,
    x: CHART_WIDTH / 2,
    y: CHART_HEIGHT / 2,
  }];

  const shownDepths = [...new Set(shown.map(node => node.depth))].sort((a, b) => a - b);
  const maxDepth = shownDepths[shownDepths.length - 1] ?? 1;
  for (const depth of shownDepths) {
    const ring = shown.filter(node => node.depth === depth);
    const radius = maxDepth === 1 ? 102 : 102 + ((depth - 1) / (maxDepth - 1)) * 82;
    ring.forEach((node, index) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * index) / ring.length;
      positioned.push({
        ...node,
        x: CHART_WIDTH / 2 + Math.cos(angle) * radius,
        y: CHART_HEIGHT / 2 + Math.sin(angle) * radius,
        ...(depth === 1 && callsByCallee.has(node.id) ? { callCoverage: callsByCallee.get(node.id) } : {}),
        ...(failuresByService.has(node.id) ? { failureRate: failuresByService.get(node.id) } : {}),
        ...(latencyById.has(node.id) ? { avgResponseTimeMs: latencyById.get(node.id)!.avgMs, p95ResponseTimeMs: latencyById.get(node.id)!.p95Ms } : {}),
      });
    });
  }

  return {
    nodes: positioned,
    edges: selectedEdges,
    totalRelatedNodes: related.length,
    shownRelatedNodes: shown.length,
    totalRelatedEdges: edges.length,
    shownRelatedEdges: selectedEdges.length,
  };
}
