import React, { useEffect, useMemo, useState } from "react";
import { aggregateImpactHopTraffic, eligibleP95Latency, getImpactHopDepths, rankImpactServiceCalls, summarizeImpactHops } from "../impactHopAnalysis";
import type { HopSummary } from "../impactHopAnalysis";
import { fetchImpactHopTrends } from "./ImpactData";
import { useDetailQuery } from "./SegmentQueryContext";
import { formatQueryError, isScanLimitError } from "./HistoryChunkRetry";
import { withNoScanLimit } from "./DqlDrillData";
import type { ImpactTarget, ImpactTopology, ImpactHopTrends } from "./ImpactData";
import type { ImpactGraphModel } from "../impactGraph";
import type { ServiceCallEvidence, ServiceTrafficEvidence } from "../impactAnalysis";
import { LoadingSpinner } from "./LoadingSpinner";

const hopColors = ["#F59E0B", "#3B82F6", "#34D399", "#EC4899", "#A78BFA", "#F97316", "#22D3EE", "#FB7185"] as const;
const panelStyle: React.CSSProperties = {
  padding: "12px 14px",
  background: "rgba(255,255,255,0.035)",
  border: "1px solid rgba(167,139,250,0.16)",
  borderRadius: 8,
};

function colorForHop(depth: number): string {
  return hopColors[(depth - 1) % hopColors.length];
}

function formatCount(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 1 });
}

function formatPercent(value: number | null): string {
  return value === null || !Number.isFinite(value) ? "Unavailable" : `${(value * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
}

function formatTime(value: number): string {
  return new Date(value).toLocaleString(undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function PanelTitle({ children, detail }: { children: React.ReactNode; detail?: string }) {
  return <div style={{ marginBottom: 9 }}>
    <div style={{ color: "#E6EDF8", fontWeight: 700, fontSize: 13 }}>{children}</div>
    {detail && <div style={{ color: "rgba(255,255,255,0.52)", fontSize: 10, marginTop: 2 }}>{detail}</div>}
  </div>;
}

function HopSummaryCards({ summaries }: { summaries: HopSummary[] }) {
  return <section style={panelStyle}>
    <PanelTitle detail="Service request metrics are measured separately from trace coverage. Hop totals can include the same request at more than one service.">Hop summary</PanelTitle>
    {summaries.length === 0
      ? <div>No downstream hop summaries are available.</div>
      : <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 8 }}>
        {summaries.map(summary => (
          <div key={summary.depth} style={{ padding: "9px 10px", borderRadius: 7, background: "rgba(0,0,0,0.16)", borderLeft: `3px solid ${colorForHop(summary.depth)}` }}>
            <div style={{ color: colorForHop(summary.depth), fontWeight: 700, marginBottom: 3 }}>Hop {summary.depth}</div>
            <div><strong>{summary.entityCount}</strong> entities · <strong>{summary.relationshipCount}</strong> links</div>
            <div>{summary.serviceCount} services · {summary.observedCallPaths} trace-observed call paths</div>
            {summary.measuredFailureRate === null
              ? <div style={{ color: "rgba(255,255,255,0.5)" }}>Service request metrics unavailable</div>
              : <div>{formatCount(summary.measuredFailures)} failed / {formatCount(summary.measuredRequests)} requests ({formatPercent(summary.measuredFailureRate)})</div>}
            {summary.bestTraceCoverage === null
              ? <div style={{ color: "rgba(255,255,255,0.5)" }}>Trace coverage unavailable</div>
              : <div>Highest single-call coverage: {formatPercent(summary.bestTraceCoverage)}</div>}
          </div>
        ))}
      </div>}
  </section>;
}

function HopFlowGraph({ graph, calls, traffic, selectedId, onSelect }: {
  graph: ImpactGraphModel;
  calls: ServiceCallEvidence[];
  traffic: ServiceTrafficEvidence[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const depths = [...new Set(graph.nodes.map(node => node.depth))].sort((a, b) => a - b);
  const maxDepth = depths[depths.length - 1] ?? 0;
  const width = Math.max(780, 130 + maxDepth * 155);
  const height = Math.max(280, ...depths.map(depth => graph.nodes.filter(node => node.depth === depth).length * 75 + 70));
  const positions = new Map<string, { x: number; y: number }>();
  for (const depth of depths) {
    const nodes = graph.nodes.filter(node => node.depth === depth).sort((a, b) => a.name.localeCompare(b.name));
    const x = 70 + depth * 155;
    nodes.forEach((node, index) => positions.set(node.id, {
      x,
      y: ((index + 1) * height) / (nodes.length + 1),
    }));
  }
  const callsByPair = new Map(calls.map(call => [`${call.callerId}\u0000${call.calleeId}`, call]));
  const trafficById = new Map(traffic.map(item => [item.serviceId, item]));
  const visibleEdges = graph.edges.filter(edge => positions.has(edge.source) && positions.has(edge.target));
  return <section style={panelStyle}>
    <PanelTitle detail="Click a node to select it and highlight its evidence below. Solid call links have trace evidence; dashed links are topology only.">Interactive hop flow</PanelTitle>
    <div style={{ overflowX: "auto", borderRadius: 6, background: "rgba(0,0,0,0.13)" }}>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Interactive hop flow with ${graph.nodes.length} representative entities and ${visibleEdges.length} links`} style={{ display: "block", maxWidth: "none" }}>
        <defs>
          <marker id="impact-hop-flow-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="rgba(210,220,240,0.55)" />
          </marker>
        </defs>
        {depths.map(depth => {
          const x = 70 + depth * 155;
          return <g key={`hop-column-${depth}`}>
            <line x1={x} y1={24} x2={x} y2={height - 20} stroke={`${colorForHop(depth || 1)}20`} strokeWidth={depth === 0 ? 0 : 1} />
            <text x={x} y={16} textAnchor="middle" fill={depth === 0 ? "#C4B5FD" : colorForHop(depth)} fontSize={10} fontWeight={700}>{depth === 0 ? "FOCUS" : `HOP ${depth}`}</text>
          </g>;
        })}
        {visibleEdges.map((edge, index) => {
          const source = positions.get(edge.source);
          const target = positions.get(edge.target);
          if (!source || !target) return null;
          const call = callsByPair.get(`${edge.source}\u0000${edge.target}`)
            ?? callsByPair.get(`${edge.target}\u0000${edge.source}`);
          const failureRate = call?.knownFailures ? call.failures / call.knownFailures : null;
          const stroke = edge.relationship !== "calls" ? "rgba(190,205,225,0.34)"
            : failureRate !== null && failureRate >= 0.1 ? "#F87171"
              : failureRate !== null && failureRate > 0 ? "#FBBF24" : "#60A5FA";
          const strokeWidth = call ? Math.min(5, 1.5 + Math.log10(1 + call.observedRequests)) : 1.3;
          const forward = source.x <= target.x;
          return <line key={`${edge.source}-${edge.target}-${edge.relationship}-${index}`}
            x1={source.x + (forward ? 16 : -16)} y1={source.y} x2={target.x + (forward ? -16 : 16)} y2={target.y}
            stroke={stroke} strokeWidth={strokeWidth} strokeDasharray={call ? undefined : "4 4"}
            markerEnd="url(#impact-hop-flow-arrow)" opacity={0.82}>
            <title>{call
              ? `${call.callerName} to ${call.calleeName}: ${formatCount(call.observedRequests)} observed traced requests, ${formatCount(call.failures)} failed of ${formatCount(call.knownFailures)} calls with known status`
              : `${edge.relationship} topology relationship at hop ${edge.depth}; no matching trace call evidence`}</title>
          </line>;
        })}
        {graph.nodes.map(node => {
          const position = positions.get(node.id);
          if (!position) return null;
          const root = node.depth === 0;
          const fill = root ? "#A78BFA" : colorForHop(node.depth);
          const selected = node.id === selectedId;
          const service = trafficById.get(node.id);
          return <g key={node.id} role="button" tabIndex={0} aria-label={`Select ${node.name}, ${root ? "focus entity" : `hop ${node.depth}`}`}
            aria-pressed={selected} onClick={() => onSelect(node.id)}
            onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSelect(node.id); } }}
            style={{ cursor: "pointer", outline: "none" }}>
            <title>{`${root ? "Focus entity" : `Hop ${node.depth}`}: ${node.name}${service?.requests ? `; ${formatCount(service.failures)} failures of ${formatCount(service.requests)} measured requests` : ""}`}</title>
            <circle cx={position.x} cy={position.y} r={selected ? 19 : 16} fill={`${fill}28`} stroke={selected ? "#FFFFFF" : fill} strokeWidth={selected ? 3 : 1.6} />
            <circle cx={position.x} cy={position.y} r={root ? 5 : 3.5} fill={fill} />
            <text x={position.x} y={position.y + 31} textAnchor="middle" fill="rgba(240,245,255,0.88)" fontSize={10}>{node.name.length > 18 ? `${node.name.slice(0, 17)}…` : node.name}</text>
            {service?.requests !== undefined && <text x={position.x} y={position.y + 43} textAnchor="middle" fill="#FCA5A5" fontSize={9}>{formatPercent(service.requests ? service.failures / service.requests : null)} failed</text>}
          </g>;
        })}
      </svg>
    </div>
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 12px", marginTop: 7, color: "rgba(255,255,255,0.52)", fontSize: 10 }}>
      <span>Link width: observed traced-request volume.</span>
      <span>Link color: sampled trace failures; gray/dashed means topology only.</span>
    </div>
  </section>;
}

function RankedPathsTable({ rootId, topology, calls, traffic, selectedId, onSelect }: {
  rootId: string;
  topology: ImpactTopology;
  calls: ServiceCallEvidence[];
  traffic: ServiceTrafficEvidence[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const rows = rankImpactServiceCalls(rootId, topology.edges, calls, traffic);
  return <section style={panelStyle}>
    <PanelTitle detail={`Ranked by traced failures, then failure rate and observed requests; showing up to 12 of ${rows.length} measured call paths.`}>Ranked paths and hotspots</PanelTitle>
    {rows.length === 0
      ? <div>No trace-observed service-call paths are available for this hop set.</div>
      : <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11, minWidth: 650 }}>
          <thead><tr style={{ color: "rgba(255,255,255,0.58)", textAlign: "left" }}>
            {["Hop", "Caller → callee", "Observed requests", "Call coverage", "Trace failures", "Service failure rate"].map(label =>
              <th key={label} scope="col" style={{ padding: "6px 7px", borderBottom: "1px solid rgba(255,255,255,0.12)", whiteSpace: "nowrap" }}>{label}</th>)}
          </tr></thead>
          <tbody>{rows.slice(0, 12).map((call, index) => (
            <tr key={`${call.callerId}:${call.calleeId}:${index}`} style={{ background: call.callerId === selectedId || call.calleeId === selectedId ? "rgba(167,139,250,0.1)" : index % 2 ? "rgba(255,255,255,0.02)" : "transparent" }}>
              <td style={{ padding: "6px 7px", color: colorForHop(call.hop), whiteSpace: "nowrap" }}>Hop {call.hop}</td>
              <td style={{ padding: "6px 7px", maxWidth: 240 }}>
                <button onClick={() => onSelect(call.calleeId)} style={{ background: "transparent", border: 0, padding: 0, textAlign: "left", color: "#DCE7FA", fontSize: 11, cursor: "pointer", overflowWrap: "anywhere" }}>
                  {call.callerName} → {call.calleeName}
                </button>
              </td>
              <td style={{ padding: "6px 7px", whiteSpace: "nowrap" }}>{formatCount(call.observedRequests)} / {formatCount(call.callerRequests)}</td>
              <td style={{ padding: "6px 7px", whiteSpace: "nowrap" }}>{formatPercent(call.traceCoverage)}</td>
              <td style={{ padding: "6px 7px", whiteSpace: "nowrap" }}>{formatCount(call.failures)} / {formatCount(call.knownFailures)} known ({formatPercent(call.traceFailureRate)})</td>
              <td style={{ padding: "6px 7px", whiteSpace: "nowrap" }}>{formatPercent(call.serviceFailureRate)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>}
    <div style={{ marginTop: 6, color: "rgba(255,255,255,0.46)", fontSize: 10 }}>Trace coverage and failure rate come from sampled traces; service failure rate comes from service request metrics. These denominators differ and are not interchangeable.</div>
  </section>;
}

interface ChartSeries {
  label: string;
  color: string;
  values: (number | null)[];
}

function TimelineChart({ title, series, startMs, endMs, formatValue, note, scaleMax }: {
  title: string;
  series: ChartSeries[];
  startMs: number;
  endMs: number;
  formatValue: (value: number) => string;
  note?: string;
  scaleMax?: number;
}) {
  const width = 720, height = 190;
  const margin = { left: 48, right: 12, top: 16, bottom: 30 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const values = series.flatMap(item => item.values.filter((value): value is number => value !== null && Number.isFinite(value)));
  if (!values.length) return <div style={{ ...panelStyle, color: "rgba(255,255,255,0.52)" }}>{title}: no measured buckets available.{note && ` ${note}`}</div>;
  const maximum = Math.max(scaleMax ?? 0, ...values, 0.001);
  const pointCount = Math.max(...series.map(item => item.values.length));
  const pathFor = (item: ChartSeries) => {
    let active = false;
    const commands: string[] = [];
    item.values.forEach((value, index) => {
      if (value === null || !Number.isFinite(value)) { active = false; return; }
      const x = margin.left + (pointCount > 1 ? index / (pointCount - 1) : 0) * plotWidth;
      const y = margin.top + plotHeight - (value / maximum) * plotHeight;
      commands.push(`${active ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`);
      active = true;
    });
    return commands.join(" ");
  };
  return <div style={panelStyle}>
    <PanelTitle detail={note}>{title}</PanelTitle>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}; ${series.map(item => item.label).join(", ")}`} style={{ display: "block", width: "100%", height: "auto" }}>
      {[0, 0.5, 1].map((fraction, index) => {
        const y = margin.top + plotHeight * fraction;
        const value = maximum * (1 - fraction);
        return <g key={fraction}>
          <line x1={margin.left} y1={y} x2={width - margin.right} y2={y} stroke="rgba(255,255,255,0.1)" />
          <text x={margin.left - 5} y={y + 3} textAnchor="end" fill="rgba(255,255,255,0.45)" fontSize={9}>{formatValue(value)}</text>
          <text x={margin.left + (plotWidth * index) / 2} y={height - 8} textAnchor={index === 0 ? "start" : index === 2 ? "end" : "middle"} fill="rgba(255,255,255,0.45)" fontSize={9}>
            {formatTime(startMs + ((endMs - startMs) * index) / 2)}
          </text>
        </g>;
      })}
      {series.map(item => <path key={item.label} d={pathFor(item)} fill="none" stroke={item.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round">
        <title>{item.label}</title>
      </path>)}
    </svg>
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 12px", fontSize: 10, color: "rgba(255,255,255,0.62)" }}>
      {series.map(item => <span key={item.label} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}><i aria-hidden="true" style={{ width: 9, height: 9, borderRadius: "50%", background: item.color }} />{item.label}</span>)}
    </div>
  </div>;
}

function HopTrendCharts({ rootId, topology, graph, trends, loading, error, onScanLimitRetry }: {
  rootId: string;
  topology: ImpactTopology;
  graph: ImpactGraphModel;
  trends: ImpactHopTrends | null;
  loading: boolean;
  error: string | null;
  onScanLimitRetry?: () => void;
}) {
  const depths = useMemo(() => getImpactHopDepths(rootId, topology.edges), [rootId, topology.edges]);
  const trafficSeries = trends?.traffic.status === "available" ? trends.traffic.data : null;
  const hopTraffic = useMemo(() => aggregateImpactHopTraffic(rootId, topology.edges, trafficSeries ?? []), [rootId, topology.edges, trafficSeries]);
  const latencyRows = trends?.latency.status === "available" ? trends.latency.data : [];
  const nodeNames = new Map(graph.nodes.map(node => [node.id, node.name]));
  const latencySeries = latencyRows.flatMap((row): ChartSeries[] => {
    const depth = depths.get(row.serviceId);
    if (depth === undefined || depth === 0) return [];
    const values = eligibleP95Latency(row);
    if (!values.some(value => value !== null)) return [];
    return [{ label: `${nodeNames.get(row.serviceId) ?? row.serviceId} · Hop ${depth}`, color: colorForHop(depth), values }];
  });
  return <section style={{ display: "flex", flexDirection: "column", gap: 8 }}>
    <div style={panelStyle}>
      <PanelTitle detail="Service metrics are grouped by shortest hop. Request totals sum service-level requests and may count a request again at another service.">Per-hop trends</PanelTitle>
      {loading && <LoadingSpinner message="Loading request and trace trend series…" size="sm" padding={16} />}
      {error && <div role="alert" style={{ color: "#FCA5A5" }}>Trend query failed: {error}{onScanLimitRetry && <button type="button" onClick={onScanLimitRetry} style={{ display: "block", marginTop: 6, padding: "3px 10px", fontSize: 11, background: "rgba(255,167,38,0.12)", border: "1px solid rgba(255,167,38,0.4)", borderRadius: 4, color: "#FFA726", cursor: "pointer", fontFamily: "inherit" }}>Retry without scan limit (may increase costs)</button>}</div>}
      {!loading && !error && !trends && <div>No representative service entities are available for trend queries.</div>}
      {!loading && trends?.traffic.status === "error" && <div role="alert" style={{ color: "#FCA5A5" }}>{trends.traffic.reason}</div>}
      {!loading && trends?.traffic.status === "unavailable" && <div>{trends.traffic.reason}</div>}
      {!loading && trends?.traffic.status === "available" && hopTraffic.length === 0 && <div>No service request timeline was returned.</div>}
    </div>
    {!loading && trends?.traffic.status === "available" && hopTraffic.length > 0 && <>
      <TimelineChart
        title="Measured service requests per interval"
        series={hopTraffic.map(item => ({ label: `Hop ${item.depth}`, color: colorForHop(item.depth), values: item.requests }))}
        startMs={trends.startMs} endMs={trends.endMs}
        formatValue={formatCount}
        note={`Bucket interval: ${trends.interval}. Totals are summed across measured services at that hop, not unique user requests.`}
      />
      <TimelineChart
        title="Measured service request failure rate"
        series={hopTraffic.map(item => ({ label: `Hop ${item.depth}`, color: colorForHop(item.depth), values: item.failureRate.map(value => value === null ? null : value * 100) }))}
        startMs={trends.startMs} endMs={trends.endMs}
        formatValue={value => `${value.toFixed(1)}%`}
        scaleMax={100}
        note="Fixed 0–100% scale. Calculated per time bucket where both request and failure metrics are available."
      />
    </>}
    {!loading && trends?.latency.status === "error" && <div role="alert" style={{ ...panelStyle, color: "#FCA5A5" }}>{trends.latency.reason}</div>}
    {!loading && trends?.latency.status === "unavailable" && <div style={panelStyle}>{trends.latency.reason}</div>}
    {!loading && trends?.latency.status === "available" && (latencySeries.length > 0
      ? <TimelineChart
        title="P95 server-span latency by service"
        series={latencySeries}
        startMs={trends.startMs} endMs={trends.endMs}
        formatValue={value => `${value.toFixed(0)} ms`}
        note="Trace-derived. Buckets with fewer than 20 spans are omitted; comparisons are per service, not an aggregated hop percentile."
      />
      : <div style={panelStyle}>P95 latency is unavailable: no displayed service had at least 20 sampled server spans in a bucket.</div>)}
  </section>;
}

function EvidenceCard({ topology, calls, traffic, graph, trends }: {
  topology: ImpactTopology;
  calls: ServiceCallEvidence[];
  traffic: ServiceTrafficEvidence[];
  graph: ImpactGraphModel;
  trends: ImpactHopTrends | null;
}) {
  const visibleServiceIds = new Set(graph.nodes.filter(node => node.id.startsWith("SERVICE-")).map(node => node.id));
  const visibleServices = visibleServiceIds.size;
  const metricServices = new Set(traffic.filter(item => visibleServiceIds.has(item.serviceId)).map(item => item.serviceId)).size;
  return <section style={{ ...panelStyle, borderColor: "rgba(96,165,250,0.22)" }}>
    <PanelTitle detail="Keep the evidence source and denominator in view when interpreting a path.">Evidence and confidence</PanelTitle>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 8 }}>
      <div><strong>Topology</strong><br />{topology.edges.length} eligible links · up to {topology.maxHops} hops{topology.edgeBudgetReached ? ` · ${topology.maxEdges}-edge budget reached` : ""}</div>
      <div><strong>Trace paths</strong><br />{calls.length} caller/callee pairs with sampled trace evidence; missing a trace is not proof that no dependency exists.</div>
      <div><strong>Service metrics</strong><br />{metricServices} of {visibleServices} displayed services have request metrics for this timeframe.</div>
      <div><strong>Latency</strong><br />{trends?.latency.status === "available" ? `P95 shown only for buckets with at least 20 spans; interval ${trends.interval}.` : "P95 is trace-derived and may be limited by sampling or unavailable telemetry."}</div>
    </div>
    <div style={{ marginTop: 8, color: "rgba(255,255,255,0.58)", fontSize: 10 }}>Topology establishes a relationship, not causation. Trace coverage, trace failures, and service-metric failures use different populations and are shown separately.</div>
  </section>;
}

export function ImpactHopAnalysis({ context, topology, graph, serviceCalls, serviceTraffic }: {
  context: ImpactTarget;
  topology: ImpactTopology;
  graph: ImpactGraphModel;
  serviceCalls: ServiceCallEvidence[];
  serviceTraffic: ServiceTrafficEvidence[];
}) {
  const execute = useDetailQuery();
  const [noScanLimit, setNoScanLimit] = useState(false);
  const [scanLimitHit, setScanLimitHit] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [trends, setTrends] = useState<ImpactHopTrends | null>(null);
  const [trendLoading, setTrendLoading] = useState(false);
  const [trendError, setTrendError] = useState<string | null>(null);
  const serviceIds = useMemo(() => graph.nodes.filter(node => node.id.startsWith("SERVICE-")).map(node => node.id), [graph]);
  const summaries = useMemo(() => summarizeImpactHops(context.entityId ?? "", topology.edges, serviceCalls, serviceTraffic), [context.entityId, topology.edges, serviceCalls, serviceTraffic]);
  const selectedNode = selectedId ? graph.nodes.find(node => node.id === selectedId) : undefined;
  const selectedService = selectedId ? serviceTraffic.find(service => service.serviceId === selectedId) : undefined;
  const selectedCalls = selectedId ? serviceCalls.filter(call => call.callerId === selectedId || call.calleeId === selectedId) : [];
  useEffect(() => {
    let active = true;
    setTrends(null);
    setTrendError(null);
    setScanLimitHit(false);
    if (!serviceIds.length) {
      setTrendLoading(false);
      return () => { active = false; };
    }
    setTrendLoading(true);
    const executor = noScanLimit ? withNoScanLimit(execute) : execute;
    fetchImpactHopTrends(context.from, context.to, serviceIds, executor)
      .then(result => { if (active) setTrends(result); })
      .catch(reason => {
        if (active) {
          setTrendError(formatQueryError(reason));
          if (isScanLimitError(reason) && !noScanLimit) setScanLimitHit(true);
        }
      })
      .finally(() => { if (active) setTrendLoading(false); });
    return () => { active = false; };
  }, [context.from, context.to, serviceIds, execute, noScanLimit]);

  return <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
    <div style={{ padding: "7px 10px", borderRadius: 7, background: "linear-gradient(90deg, rgba(139,92,246,0.18), rgba(59,130,246,0.08))", color: "#DCE7FA", fontSize: 11 }}>
      Expanded analysis uses the currently displayed representative service entities and selected timeframe. It does not imply causation.
    </div>
    <HopSummaryCards summaries={summaries} />
    <HopFlowGraph graph={graph} calls={serviceCalls} traffic={serviceTraffic} selectedId={selectedId} onSelect={setSelectedId} />
    {selectedNode && <section style={{ ...panelStyle, borderColor: "rgba(167,139,250,0.28)" }}>
      <PanelTitle>{selectedNode.name} · {selectedNode.depth === 0 ? "focus entity" : `Hop ${selectedNode.depth}`}</PanelTitle>
      {selectedService
        ? <div>{formatCount(selectedService.failures)} failed of {formatCount(selectedService.requests)} measured requests ({formatPercent(selectedService.requests ? selectedService.failures / selectedService.requests : null)}).</div>
        : <div>Service request metrics are unavailable for this entity.</div>}
      <div>{selectedCalls.length} trace-observed service-call paths in this timeframe.</div>
      <button onClick={() => setSelectedId(null)} style={{ marginTop: 6, border: "1px solid rgba(255,255,255,0.15)", background: "rgba(255,255,255,0.05)", color: "#DCE7FA", borderRadius: 5, padding: "3px 8px", fontSize: 10, cursor: "pointer" }}>Clear selection</button>
    </section>}
    <RankedPathsTable rootId={context.entityId ?? ""} topology={topology} calls={serviceCalls} traffic={serviceTraffic} selectedId={selectedId} onSelect={setSelectedId} />
    <HopTrendCharts rootId={context.entityId ?? ""} topology={topology} graph={graph} trends={trends} loading={trendLoading} error={trendError} onScanLimitRetry={scanLimitHit ? () => { setTrendError(null); setScanLimitHit(false); setNoScanLimit(true); } : undefined} />
    <EvidenceCard topology={topology} calls={serviceCalls} traffic={serviceTraffic} graph={graph} trends={trends} />
  </div>;
}
