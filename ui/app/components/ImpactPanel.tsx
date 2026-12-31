import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { estimateObservedConversionValue, estimateCohortLostRevenue, formatConversionValueEstimate } from "../conversionValue";
import { getImpactAovMetric, fetchImpactData } from "./ImpactData";
import { useDetailQuery } from "./SegmentQueryContext";
import { formatQueryError, isScanLimitError } from "./HistoryChunkRetry";
import { withNoScanLimit } from "./DqlDrillData";
import type { ImpactData, ImpactEvidence, ImpactTarget, ImpactTopology } from "./ImpactData";
import { buildImpactGraphModel } from "../impactGraph";
import type { ImpactGraphModel } from "../impactGraph";
import { DEFAULT_IMPACT_HOPS, MAX_IMPACT_HOPS } from "./ImpactData";
import { priorityForMetric } from "../impactAnalysis";
import type { ServiceCallEvidence, ServiceLatencyEvidence, ServiceTrafficEvidence } from "../impactAnalysis";
import { PopupCloseButton, PopupWindow } from "./PopupWindow";
import { ImpactHopAnalysis } from "./ImpactHopAnalysis";
import { analysisWindow, AnalysisWindowControl } from "./AnalysisWindowControl";
import { makeDqlMetricFmt } from "../queries";
import { LoadingSpinner } from "./LoadingSpinner";

const priorityColors = { critical: "#F87171", warning: "#FBBF24", normal: "#34D399", unrated: "#94A3B8" } as const;
const SCAN_LIMIT_RE = /\b(?:execution|query) was stopped after\b.{0,200}\bscanned\b/i;
function isScanLimitReason(reason: string): boolean { return SCAN_LIMIT_RE.test(reason); }
function hasScanLimitInData(data: ImpactData): boolean {
  const fields: { status: string; reason?: string }[] = [
    data.topology, data.processes, data.serviceTraffic, data.serviceLatency, data.serviceCalls, data.sessions, data.mobile, data.cohorts,
    ...(data.databaseServices ? [data.databaseServices] : []),
  ];
  return fields.some(f => f.status === "error" && isScanLimitReason(f.reason ?? ""));
}
const hopColors = ["#F59E0B", "#3B82F6", "#34D399", "#EC4899", "#A78BFA", "#F97316"] as const;

function colorForHop(depth: number): string {
  return hopColors[(depth - 1) % hopColors.length];
}

function evidence<T>(item: ImpactEvidence<T>, render: (data: T, note?: string) => React.ReactNode, unavailableText: string) {
  if (item.status === "available") return <>{render(item.data, item.note)}</>;
  if (item.status === "error") {
    if (isScanLimitReason(item.reason)) return <div role="alert" style={{ color: "#FBBF24" }}>Scan limit reached — use the <strong>Retry without scan limit</strong> button above to fetch this data without a cap.</div>;
    return <div role="alert" style={{ color: "#FCA5A5" }}>{item.reason}</div>;
  }
  return <div>{item.reason || unavailableText}</div>;
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return <section style={{ padding: "11px 13px", background: "rgba(255,255,255,0.045)", borderRadius: 8, lineHeight: 1.55 }}>
    <strong style={{ display: "block", marginBottom: 5, color: "#E6EDF8" }}>{title}</strong>
    {children}
  </section>;
}

function countText(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function isFrontendErrorMetric(target: ImpactTarget): boolean {
  return target.metric.metricKey === "dt.frontend.error.count" || target.metric.metricKey === "dt.rum.error.count";
}

function cohortSummary(cohorts: NonNullable<Extract<ImpactData["cohorts"], { status: "available" }>["data"]>) {
  const affectedRate = cohorts.affectedSessions ? cohorts.affectedConverted / cohorts.affectedSessions : null;
  const baselineRate = cohorts.baselineSessions ? cohorts.baselineConverted / cohorts.baselineSessions : null;
  return {
    affectedRate,
    baselineRate,
  };
}

interface ComparisonBarItem {
  label: string;
  amount: number | null;
  valueText: string;
  detail: string;
  color: string;
}

function ComparisonBarChart({ title, ariaLabel, items, scaleMax, scaleLabel }: {
  title: string; ariaLabel: string; items: ComparisonBarItem[]; scaleMax: number; scaleLabel: string;
}) {
  return <div style={{ margin: "9px 0 5px", padding: "9px 10px", background: "rgba(0,0,0,0.16)", borderRadius: 6 }}>
    <div style={{ fontSize: 11, fontWeight: 700, color: "rgba(255,255,255,0.82)", marginBottom: 6 }}>{title}</div>
    <div role="img" aria-label={ariaLabel}>
      {items.map(item => {
        const width = item.amount === null || !Number.isFinite(item.amount) || scaleMax <= 0
          ? 0
          : Math.min(100, Math.max(0, item.amount / scaleMax * 100));
        return <div key={item.label} style={{ marginBottom: 7 }}>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(112px, 1fr) minmax(80px, 2fr) auto", gap: 8, alignItems: "center" }}>
            <span style={{ overflowWrap: "anywhere" }}>{item.label}</span>
            <div aria-hidden="true" style={{ height: 10, background: "rgba(255,255,255,0.08)", borderRadius: 5, overflow: "hidden" }}>
              <div style={{ width: `${width}%`, height: "100%", background: item.color, borderRadius: 5, transition: "width 0.2s ease" }} />
            </div>
            <strong style={{ minWidth: 58, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{item.valueText}</strong>
          </div>
          <div style={{ marginLeft: 2, color: "rgba(255,255,255,0.52)", fontSize: 10 }}>{item.detail}</div>
        </div>;
      })}
    </div>
    <div style={{ color: "rgba(255,255,255,0.4)", fontSize: 10 }}>{scaleLabel}</div>
  </div>;
}

function shortNodeName(name: string): string {
  return name.length > 14 ? `${name.slice(0, 13)}…` : name;
}

function percentText(value: number): string {
  return `${(value * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
}

function formatResponseTime(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms)}ms`;
}

function responseTimeColor(p95Ms: number): string {
  if (p95Ms > 2000) return "#F87171";
  if (p95Ms > 500) return "#FB923C";
  if (p95Ms > 100) return "#FBBF24";
  return "#34D399";
}

function isPerformanceMetric(metric: { label?: string; metricKey?: string }): boolean {
  const label = (metric.label ?? "").toLowerCase();
  const key = (metric.metricKey ?? "").toLowerCase();
  return /time|latency|duration|p50|p75|p90|p95|p99|slow|response/.test(label)
    || /response_time|duration|latency/.test(key);
}

function BlastRadiusChart({ graph, entityName, blastMode }: {
  graph: ImpactGraphModel;
  entityName: string;
  blastMode: "failures" | "performance";
}) {
  const nodeById = new Map(graph.nodes.map(node => [node.id, node]));
  return <div style={{ margin: "9px 0 7px", padding: "8px 8px 4px", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 6, background: "rgba(0,0,0,0.12)" }}>
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 12px", justifyContent: "center", fontSize: 10, color: "rgba(255,255,255,0.65)", marginBottom: 3 }}>
      {[["#A78BFA", "Selected entity"], [hopColors[0], "Hop rings show depth"]].map(([color, label]) => (
        <span key={label} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: "50%", background: color }} />{label}</span>
      ))}
      <span>{blastMode === "failures" ? "Labels show traced request coverage and measured service failure rate where available." : "Labels show traced request coverage and measured p95 response time where available."}</span>
    </div>
    <svg viewBox="0 0 800 450" role="img" aria-label={`Smartscape blast radius centered on ${entityName}; ${graph.shownRelatedNodes} representative entities and ${graph.shownRelatedEdges} relationships displayed from ${graph.totalRelatedNodes} entities and ${graph.totalRelatedEdges} relationships`} style={{ display: "block", width: "100%", height: "auto" }}>
      <defs>
        <marker id="impact-blast-arrowhead" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill="rgba(170,190,220,0.62)" />
        </marker>
      </defs>
      {graph.edges.map((edge, index) => {
        const source = nodeById.get(edge.source);
        const target = nodeById.get(edge.target);
        if (!source || !target) return null;
        const dx = target.x - source.x, dy = target.y - source.y;
        const distance = Math.hypot(dx, dy) || 1;
        const targetRadius = target.depth === 0 ? 22 : 15;
        return <line key={`${edge.source}:${edge.target}:${edge.relationship}:${index}`}
          x1={source.x} y1={source.y} x2={target.x - dx / distance * targetRadius} y2={target.y - dy / distance * targetRadius}
          stroke="rgba(170,190,220,0.38)" strokeWidth={1.4} markerEnd="url(#impact-blast-arrowhead)">
          <title>{`Hop ${edge.depth}: ${edge.source} → ${edge.relationship} → ${edge.target}`}</title>
        </line>;
      })}
      {graph.nodes.map(node => {
        const root = node.depth === 0;
        const fill = root ? "#8B5CF6" : colorForHop(node.depth);
        const radius = root ? 22 : 15;
        return <g key={node.id}>
          <title>{`${root ? "Selected entity" : `${node.depth} hop`}: ${node.name} (${node.id})${node.callCoverage === undefined ? "" : `; included in ${percentText(node.callCoverage)} of focus requests`}${blastMode === "failures" ? (node.failureRate === undefined ? "" : `; ${percentText(node.failureRate)} measured request failures`) : (node.p95ResponseTimeMs === undefined ? "" : `; ${formatResponseTime(node.p95ResponseTimeMs)} p95 response time`)}`}</title>
          <circle cx={node.x} cy={node.y} r={radius} fill={`${fill}30`} stroke={fill} strokeWidth={2} />
          <circle cx={node.x} cy={node.y} r={root ? 5 : 3.5} fill={fill} />
          <text x={node.x} y={node.y + radius + 14} textAnchor="middle" fill="rgba(235,240,250,0.82)" fontSize={10}>{shortNodeName(node.name)}</text>
          {node.callCoverage !== undefined && <text x={node.x} y={node.y + radius + 26} textAnchor="middle" fill="#FBBF24" fontSize={9} fontWeight={700}>{percentText(node.callCoverage)} coverage</text>}
          {blastMode === "failures"
            ? node.failureRate !== undefined && <text x={node.x} y={node.y + radius + (node.callCoverage === undefined ? 26 : 38)} textAnchor="middle" fill="#F87171" fontSize={9}>{percentText(node.failureRate)} failed</text>
            : node.p95ResponseTimeMs !== undefined && <text x={node.x} y={node.y + radius + (node.callCoverage === undefined ? 26 : 38)} textAnchor="middle" fill={responseTimeColor(node.p95ResponseTimeMs)} fontSize={9}>{formatResponseTime(node.p95ResponseTimeMs)} p95</text>
          }
        </g>;
      })}
    </svg>
    {(graph.shownRelatedNodes < graph.totalRelatedNodes || graph.shownRelatedEdges < graph.totalRelatedEdges) && (
      <div style={{ fontSize: 10, color: "rgba(255,255,255,0.48)", textAlign: "center", margin: "0 0 3px" }}>
        Showing the {graph.shownRelatedNodes} highest-signal entities and {graph.shownRelatedEdges} of {graph.totalRelatedEdges} relationships. Lower-priority topology is omitted from this view.
      </div>
    )}
  </div>;
}

function HopImpactCard({ rootId, topology, serviceCalls, serviceTraffic, serviceLatency, blastMode }: {
  rootId: string;
  topology: ImpactTopology;
  serviceCalls: ServiceCallEvidence[];
  serviceTraffic: ServiceTrafficEvidence[];
  serviceLatency: ServiceLatencyEvidence[];
  blastMode: "failures" | "performance";
}) {
  const depthById = new Map<string, number>([[rootId, 0]]);
  for (const edge of topology.edges) {
    const parent = edge.neighbor === edge.source ? edge.target : edge.source;
    if (!depthById.has(parent)) depthById.set(parent, edge.depth - 1);
    if (!depthById.has(edge.neighbor)) depthById.set(edge.neighbor, edge.depth);
  }
  const callRows = [...serviceCalls].sort((a, b) =>
    b.observedRequests / Math.max(1, b.callerRequests) - a.observedRequests / Math.max(1, a.callerRequests)
    || a.callerName.localeCompare(b.callerName)
    || a.calleeName.localeCompare(b.calleeName));
  const callItems: ComparisonBarItem[] = callRows.slice(0, 12).map(call => {
    const callerDepth = depthById.get(call.callerId);
    const hop = callerDepth === undefined ? "Hop ?" : `Hop ${callerDepth + 1}`;
    const coverage = call.callerRequests ? call.observedRequests / call.callerRequests : null;
    const failureRate = call.knownFailures ? percentText(call.failures / call.knownFailures) : "unavailable";
    return {
      label: `${hop}: ${call.callerName} → ${call.calleeName}`,
      amount: coverage,
      valueText: coverage === null ? "Unavailable" : percentText(coverage),
      detail: `${countText(call.observedRequests)} of ${countText(call.callerRequests)} caller requests · ${countText(call.calls)} calls · ${failureRate} of calls with known status failed`,
      color: "#FBBF24",
    };
  });
  const trafficItems: ComparisonBarItem[] = [...serviceTraffic]
    .sort((a, b) => (b.requests ? b.failures / b.requests : -1) - (a.requests ? a.failures / a.requests : -1))
    .slice(0, 12)
    .map(service => {
      const failureRate = service.requests ? service.failures / service.requests : null;
      return {
        label: service.serviceName,
        amount: failureRate,
        valueText: failureRate === null ? "Unavailable" : percentText(failureRate),
        detail: `${countText(service.failures)} failed of ${countText(service.requests)} requests`,
        color: "#F87171",
      };
    });
  const latencyItems: ComparisonBarItem[] = [...serviceLatency]
    .sort((a, b) => b.p95Ms - a.p95Ms)
    .slice(0, 12)
    .map(service => ({
      label: service.serviceName,
      amount: service.p95Ms,
      valueText: formatResponseTime(service.p95Ms),
      detail: `avg: ${formatResponseTime(service.avgMs)}`,
      color: responseTimeColor(service.p95Ms),
    }));
  const latencyScaleMax = Math.max(100, ...latencyItems.map(item => item.amount ?? 0)) * 1.1;
  return <Card title="Hop impact analysis">
    <div>Request coverage shows how often a caller's traced requests included a downstream service. Failure rates are measured separately from service request metrics; trace sampling and telemetry coverage can affect both, and neither proves causation.</div>
    {callItems.length > 0
      ? <ComparisonBarChart title="Observed downstream request coverage" ariaLabel={`Downstream request coverage for ${callRows.length} traced service-call relationships.`} items={callItems} scaleMax={1} scaleLabel="Fixed scale: 0–100% of each caller's distinct traced requests." />
      : <div style={{ marginTop: 8 }}>No trace-observed service-call coverage was returned for these hops.</div>}
    {blastMode === "failures"
      ? trafficItems.length > 0
        ? <ComparisonBarChart title="Service request failure rate" ariaLabel={`Measured request failure rates for ${serviceTraffic.length} related services.`} items={trafficItems} scaleMax={1} scaleLabel="Fixed scale: 0–100% of measured service requests." />
        : <div style={{ marginTop: 8 }}>No service request failure metrics were returned for these hops.</div>
      : latencyItems.length > 0
        ? <ComparisonBarChart title="Service p95 response time" ariaLabel={`Measured p95 response times for ${serviceLatency.length} related services.`} items={latencyItems} scaleMax={latencyScaleMax} scaleLabel="Scale is relative to the highest p95 response time shown." />
        : <div style={{ marginTop: 8 }}>No span-based latency evidence was returned for these hops.</div>
    }
    {callRows.length > 12 && <div style={{ color: "rgba(255,255,255,0.55)", fontSize: 10 }}>Showing the 12 highest request-coverage call paths here; full trace-call details remain below.</div>}
  </Card>;
}

function CohortCard({ target, data, aovMetric }: { target: ImpactTarget; data: ImpactData; aovMetric?: ImpactTarget["metric"] }) {
  if (data.cohorts.status !== "available") return evidence(data.cohorts, () => null, "A comparable conversion cohort is unavailable.");
  const cohorts = data.cohorts.data;
  const summary = cohortSummary(cohorts);
  const loss = aovMetric ? estimateCohortLostRevenue(cohorts.affectedSessions, cohorts.affectedConverted, cohorts.baselineSessions, cohorts.baselineConverted, aovMetric) : undefined;
  const observed = target.conversionCounts ? estimateObservedConversionValue(cohorts.affectedConverted, target.metric) : undefined;
  const rate = (value: number | null) => value === null ? "unavailable" : `${(value * 100).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
  const errorPage = isFrontendErrorMetric(target) && target.dimensionField === "page.name";
  const errorApp = isFrontendErrorMetric(target) && target.dimensionField === "frontend.name";
  const label = target.conversionCounts ? "Selected breakdown" : errorPage ? "Sessions with an error on this page" : errorApp ? "Sessions with an error in this app" : "Threshold-exceeding action sessions";
  const baselineLabel = target.conversionCounts ? "Other breakdown values" : errorPage ? "Sessions without an error on this page" : errorApp ? "Sessions without an error in this app" : "Within-threshold action sessions";
  const rateItems: ComparisonBarItem[] = [
    { label, amount: summary.affectedRate, valueText: rate(summary.affectedRate), detail: `${countText(cohorts.affectedConverted)} of ${countText(cohorts.affectedSessions)} converted`, color: "#A78BFA" },
    { label: baselineLabel, amount: summary.baselineRate, valueText: rate(summary.baselineRate), detail: `${countText(cohorts.baselineConverted)} of ${countText(cohorts.baselineSessions)} converted`, color: "#60A5FA" },
  ];
  const revenueItems: ComparisonBarItem[] = [
    ...(target.conversionCounts ? [{ label: "Observed conversion value", amount: observed?.amount ?? null, valueText: observed ? formatConversionValueEstimate(observed) : "Unavailable", detail: `${countText(cohorts.affectedConverted)} observed conversions`, color: "#34D399" }] : []),
    ...(aovMetric ? [{ label: "Estimated lost revenue", amount: loss?.value.amount ?? null, valueText: loss ? formatConversionValueEstimate(loss.value) : "Unavailable", detail: loss ? `${countText(loss.lostConversions)} estimated conversions below comparison rate` : "No measurable conversion-rate deficit", color: "#FBBF24" }] : []),
  ];
  const maxRevenue = Math.max(0, ...revenueItems.map(item => item.amount ?? 0));
  return <Card title="Conversion and revenue comparison">
    <div>{label}: {countText(cohorts.affectedConverted)} of {countText(cohorts.affectedSessions)} converted ({rate(summary.affectedRate)}).</div>
    <div>{baselineLabel}: {countText(cohorts.baselineConverted)} of {countText(cohorts.baselineSessions)} converted ({rate(summary.baselineRate)}).</div>
    <ComparisonBarChart title="Conversion rate by cohort" ariaLabel={`Conversion rate comparison: ${label}, ${rate(summary.affectedRate)}; ${baselineLabel}, ${rate(summary.baselineRate)}.`} items={rateItems} scaleMax={1} scaleLabel="Fixed scale: 0–100%." />
    {cohorts.affectedInstances !== undefined && cohorts.baselineInstances !== undefined && (
      <div>Distinct browser instances: {countText(cohorts.affectedInstances)} in the affected sessions and {countText(cohorts.baselineInstances)} in the comparison sessions. Missing instance IDs are not counted; instances are not unique people.</div>
    )}
    {target.conversionCounts && <div>Estimated value of observed conversions: {observed ? formatConversionValueEstimate(observed) : "Configure a positive AOV and 3-letter currency on the conversion metric."}</div>}
    {loss
      ? <div>Estimated lost revenue: <strong>{formatConversionValueEstimate(loss.value)}</strong> ({countText(loss.lostConversions)} estimated conversions below the comparison rate).</div>
      : aovMetric
        ? <div>Estimated lost revenue: unavailable because the selected cohort has no measurable conversion-rate deficit or comparison sample.</div>
        : <div>Revenue estimate unavailable: configure AOV and currency on a conversion metric.</div>}
    {(observed || loss) && <ComparisonBarChart title="Revenue estimates" ariaLabel={`Revenue comparison: ${revenueItems.map(item => `${item.label}, ${item.valueText}`).join("; ")}.`} items={revenueItems} scaleMax={maxRevenue || 1} scaleLabel="Bars share a scale relative to the largest displayed amount; estimates are not guaranteed recoverable revenue." />}
    <div style={{ marginTop: 5, color: "rgba(255,255,255,0.62)" }}>The comparison is an observed association, not proof that this metric caused the conversion difference. Revenue is estimated as the measured cohort-rate gap × affected sessions × AOV; it is not guaranteed recoverable revenue.</div>
  </Card>;
}

export function ImpactPanel({ context: selectedContext, onClose }: { context: ImpactTarget; onClose: () => void }) {
  const [days, setDays] = useState(30);
  const [blastMode, setBlastMode] = useState<"failures" | "performance">(() => isPerformanceMetric(selectedContext.metric) ? "performance" : "failures");
  const context = useMemo(() => ({ ...selectedContext, ...analysisWindow(selectedContext.to, days) }), [selectedContext, days]);
  const execute = useDetailQuery();
  const [noScanLimit, setNoScanLimit] = useState(false);
  const [scanLimitHit, setScanLimitHit] = useState(false);
  const [data, setData] = useState<ImpactData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [maxHops, setMaxHops] = useState(DEFAULT_IMPACT_HOPS);
  const [showHopAnalysis, setShowHopAnalysis] = useState(false);
  const [databaseServiceId, setDatabaseServiceId] = useState<string>();
  const contextKey = useMemo(() => JSON.stringify(context), [context]);
  const contextRef = useRef(context);
  const reportRef = useRef<HTMLDivElement>(null);
  contextRef.current = context;
  const aovMetric = getImpactAovMetric(context);
  const priority = priorityForMetric(context.metric, context.value);
  const rootId = data?.entityId ?? context.entityId;
  const databaseService = data?.databaseServices?.status === "available"
    ? data.databaseServices.data.services.find(service => service.id === rootId)
    : undefined;
  const rootName = databaseService?.name ?? context.entityName ?? context.row;
  useEffect(() => { setDatabaseServiceId(undefined); }, [contextKey]);
  useEffect(() => {
    let active = true;
    setData(null);
    setError(null);
    setScanLimitHit(false);
    setLoading(true);
    const executor = noScanLimit ? withNoScanLimit(execute) : execute;
    fetchImpactData({ ...contextRef.current, databaseServiceId }, maxHops, executor).then(result => {
      if (!active) return;
      setData(result);
      if (!noScanLimit && hasScanLimitInData(result)) setScanLimitHit(true);
    }).catch(reason => {
        if (active) {
          setError(formatQueryError(reason));
          if (isScanLimitError(reason) && !noScanLimit) setScanLimitHit(true);
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [contextKey, maxHops, databaseServiceId, execute, noScanLimit]);
  const graph = useMemo(() => {
    const rootId = data?.entityId ?? context.entityId;
    if (!rootId || data?.topology.status !== "available") return null;
    return buildImpactGraphModel(data.topology.data.edges, rootId, rootName, {
      serviceCalls: data.serviceCalls.status === "available" ? data.serviceCalls.data : [],
      serviceTraffic: data.serviceTraffic.status === "available" ? data.serviceTraffic.data : [],
      serviceLatency: data.serviceLatency.status === "available" ? data.serviceLatency.data : [],
    });
  }, [context.entityId, data, rootName]);
  const exportPdf = () => {
    if (!reportRef.current || loading) return;
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      window.alert("Unable to open the PDF report. Please allow pop-ups and try again.");
      return;
    }
    const doc = printWindow.document;
    doc.title = `Impact - ${context.row}`;
    const style = doc.createElement("style");
    style.textContent = `
      body { font: 12px 'Segoe UI', system-ui, sans-serif; color: #172033; margin: 24px; }
      h1 { font-size: 24px; margin: 0 0 6px; }
      .meta { color: #4b5563; margin: 4px 0; overflow-wrap: anywhere; }
      .report { display: block !important; overflow: visible !important; max-height: none !important; }
      .report * { color: #172033 !important; }
      .report section { margin: 10px 0; border: 1px solid #d5dce7; }
      .report svg { max-width: 100% !important; height: auto !important; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
      .report svg text { fill: #172033; }
      .report div { overflow: visible !important; max-height: none !important; }
      @page { margin: 1cm; }
      @media print { body { margin: 0; } }
    `;
    doc.head.appendChild(style);
    const title = doc.createElement("h1");
    title.textContent = "Impact";
    doc.body.appendChild(title);
    for (const text of [context.row, `${context.metric.label} · ${context.from.replace(/^"|"$/g, "")} to ${context.to.replace(/^"|"$/g, "")}`, `Generated ${new Date().toLocaleString()}`]) {
      const line = doc.createElement("p");
      line.className = "meta";
      line.textContent = text;
      doc.body.appendChild(line);
    }
    const report = doc.importNode(reportRef.current, true);
    report.className = "report";
    report.querySelectorAll("[data-impact-control]").forEach(control => control.remove());
    report.querySelectorAll("button").forEach(button => button.replaceWith(doc.createTextNode(button.textContent ?? "")));
    doc.body.appendChild(report);
    setTimeout(() => printWindow.print(), 400);
  };

  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 100011, display: "flex", alignItems: "center", justifyContent: "center", padding: 18, background: "rgba(0,0,0,0.62)" }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <PopupWindow style={{ background: "rgba(20,24,46,0.99)", border: "1px solid rgba(167,139,250,0.35)", borderRadius: 12, padding: "20px 22px", width: 760, maxWidth: "96vw", maxHeight: "86vh", color: "#E0E6F0", fontSize: 13, lineHeight: 1.55, boxShadow: "0 12px 48px rgba(0,0,0,0.55)", overflow: "hidden", display: "flex", flexDirection: "column" }}>
        <div data-popup-drag-handle style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, marginBottom: 12 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 17, fontWeight: 700, color: "#fff" }}>Impact</div>
            <div style={{ color: "rgba(255,255,255,0.62)", overflowWrap: "anywhere" }}>{context.row}</div>
            <div style={{ color: "rgba(255,255,255,0.4)", fontSize: 11 }}>{context.metric.label} · {context.from.replace(/^"|"$/g, "")} to {context.to.replace(/^"|"$/g, "")}</div>
            <AnalysisWindowControl days={days} onChange={setDays} />
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
            <div data-impact-control style={{ display: "flex", gap: 0, border: "1px solid rgba(69,137,255,0.3)", borderRadius: 6, overflow: "hidden" }}>
              {(["failures", "performance"] as const).map(mode => (
                <button key={mode} type="button" onClick={() => setBlastMode(mode)} title={mode === "failures" ? "Show failure rates on blast radius" : "Show response time on blast radius"} style={{ padding: "4px 10px", fontSize: 11, fontWeight: 600, cursor: "pointer", border: "none", background: blastMode === mode ? "rgba(69,137,255,0.3)" : "transparent", color: blastMode === mode ? "#7ab4ff" : "rgba(255,255,255,0.45)" }}>
                  {mode === "failures" ? "Failures" : "Response Time"}
                </button>
              ))}
            </div>
            <button type="button" onClick={exportPdf} disabled={loading} aria-label="Export Impact as PDF" title="Open a printable Impact report" style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 6, color: "#7ab4ff", padding: "4px 10px", cursor: loading ? "not-allowed" : "pointer", opacity: loading ? 0.5 : 1, fontSize: 12, fontWeight: 600 }}>📄 PDF</button>
            <PopupCloseButton onClick={onClose} style={{ background: "rgba(128,128,128,0.2)", border: "1px solid rgba(128,128,128,0.3)", borderRadius: 6, color: "#fff", padding: "4px 10px", cursor: "pointer", fontSize: 13 }}>✕</PopupCloseButton>
          </div>
        </div>
        <div ref={reportRef} style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 9, paddingRight: 4 }}>
          <Card title="Priority and signal">
            <div>Selected-range priority: <strong style={{ color: priorityColors[priority] }}>{priority === "unrated" ? "Not rated" : priority}</strong>{context.value !== undefined ? ` · ${context.metric.label}: ${makeDqlMetricFmt(context.metric)(context.value)}` : ""}</div>
            {priority === "unrated"
              ? <div>Configure distinct warning and critical thresholds to classify this metric.</div>
              : <div>Priority is based on this metric's configured warning and critical thresholds; user/entity counts and revenue evidence are shown separately below.</div>}
          </Card>

          {loading && <LoadingSpinner message="Loading impact evidence…" size="sm" padding={16} />}
          {error && <div role="alert" style={{ color: "#FCA5A5" }}>Impact analysis failed: {error}</div>}
          {!loading && scanLimitHit && !noScanLimit && (
            <div role="alert" style={{ padding: "10px 13px", background: "rgba(255,167,38,0.1)", border: "1px solid rgba(255,167,38,0.45)", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <span style={{ color: "#FBBF24", fontSize: 12 }}>One or more queries hit the Dynatrace scan limit. Some sections show partial or no results.</span>
              <button type="button" onClick={() => { setError(null); setScanLimitHit(false); setNoScanLimit(true); }} style={{ flexShrink: 0, padding: "5px 14px", fontSize: 12, background: "rgba(255,167,38,0.18)", border: "1px solid rgba(255,167,38,0.5)", borderRadius: 5, color: "#FFA726", cursor: "pointer", fontFamily: "inherit", fontWeight: 600, whiteSpace: "nowrap" }}>Retry without scan limit (may increase costs)</button>
            </div>
          )}
          {data && <>
            {context.conversionCounts && <CohortCard target={context} data={data} aovMetric={aovMetric} />}
            {!context.conversionCounts && isFrontendErrorMetric(context) && (
              data.cohorts.status === "available"
                ? <CohortCard target={context} data={data} aovMetric={aovMetric} />
                : <Card title="Error-associated conversion and revenue">{evidence(data.cohorts, () => null, "A comparable conversion cohort is unavailable.")}{aovMetric && <div>AOV is configured, but revenue requires an app-scoped supported conversion query and a compatible frontend or page breakdown.</div>}</Card>
            )}
            {!context.conversionCounts && context.metric.metricKey === "dt.frontend.user_action.duration" && (
              data.cohorts.status === "available"
                ? <CohortCard target={context} data={data} aovMetric={aovMetric} />
                : <Card title="User-action exposure and revenue">{evidence(data.cohorts, () => null, "A comparable conversion cohort is unavailable.")}{aovMetric && <div>AOV is configured, but lost revenue is not estimated without affected-vs-baseline conversion evidence.</div>}</Card>
            )}

            {data.mobile.status !== "unavailable" && <Card title="Recorded user impact">
              {evidence(
                data.mobile,
                mobile => mobile.kind === "errors"
                  ? <><div>Error events: {countText(mobile.events ?? 0)} · distinct sessions: {countText(mobile.sessions)} · distinct instances: {countText(mobile.users ?? 0)}.</div><div>These are error-event observations; missing IDs are not counted and event counts may differ from metric counts.</div></>
                  : <><div>Recorded sessions: {countText(mobile.sessions)}.</div><div>Sessions with errors: {mobile.errorCoverage ? `${countText(mobile.errors ?? 0)} of ${countText(mobile.errorCoverage)} reporting error telemetry (${(100 * (mobile.errors ?? 0) / mobile.errorCoverage).toFixed(2)}%)` : "unavailable: no sessions reported the error field"}.</div><div>Sessions with crashes: {mobile.crashCoverage ? `${countText(mobile.crashes ?? 0)} of ${countText(mobile.crashCoverage)} reporting crash telemetry (${(100 * (mobile.crashes ?? 0) / mobile.crashCoverage).toFixed(2)}%)` : "unavailable: no sessions reported the crash field"}.</div><div>Rates use only sessions reporting the corresponding field. Sessions are counted by start time, can be delayed after ending, and can include errors from other frontends in the same session.</div></>,
                "No session evidence was returned.",
              )}</Card>}

            {data.sessions.status !== "unavailable" && <Card title="Trace-linked user and request exposure">
              {evidence(data.sessions, sessions => <div>{countText(sessions.sessions)} distinct sessions and {countText(sessions.users)} distinct instances had {countText(sessions.requests)} RUM requests linked by trace ID to {databaseService ? "the selected calling service" : "this entity"} in the selected timeframe. This demonstrates trace association, not that the entity caused user impact.</div>, "No trace-linked user evidence was returned.")}
            </Card>}

            {data.databaseServices && <Card title="Database span callers">
              {evidence(data.databaseServices, result => result.services.length ? <>
                <div>Observed database spans identify calling services, not a unique database entity. Select a service to explore its Smartscape topology; this is a service-centered blast radius, not a database-wide or causal impact measurement. Same-named databases can be combined, and spans without service IDs are excluded.</div>
                <label>Calling service{" "}<select aria-label="Database calling service" value={rootId ?? ""} onChange={event => setDatabaseServiceId(event.target.value)} style={{ background: "#151a25", color: "#e5edfc", padding: 5, maxWidth: "100%" }}>
                  {result.services.map(service => <option key={service.id} value={service.id}>{service.name} ({countText(service.spans)} observed spans)</option>)}
                </select></label>
                {result.truncated && <div>Showing the top 25 services by observed span count; additional services were omitted.</div>}
              </> : <div>No database spans with verified calling-service IDs were returned for this row and timeframe.</div>, "Database caller evidence unavailable.")}
            </Card>}

            {(data.topology.status !== "unavailable" || data.databaseServices || context.mobileApp || context.frontendApp || context.mobileSession || context.errorFrontend || context.entityField === "dt.smartscape.host") && <Card title="Smartscape blast radius">
              {data.mobileIdentity && data.mobileIdentity.missing > 0 && <div role="status" style={{ color: "#FBBF24", background: "rgba(251,191,36,0.1)", border: "1px solid rgba(251,191,36,0.35)", borderRadius: 6, padding: "8px 10px", marginBottom: 8 }}>
                <strong>Incomplete frontend attribution:</strong> {countText(data.mobileIdentity.missing)} of {countText(data.mobileIdentity.events)} mobile events in the selected timeframe have no frontend ID. Topology and hop analysis cover the one identified frontend only; these unattributed events may belong to a different frontend.
              </div>}
              {data.frontendIdentity && data.frontendIdentity.missing > 0 && <div role="status" style={{ color: "#FBBF24", background: "rgba(251,191,36,0.1)", border: "1px solid rgba(251,191,36,0.35)", borderRadius: 6, padding: "8px 10px", marginBottom: 8 }}>
                <strong>Incomplete frontend attribution:</strong> {countText(data.frontendIdentity.missing)} of {countText(data.frontendIdentity.events)} web events in the analysis window have no frontend ID. Topology and hop analysis cover the one identified frontend only; these unattributed events may belong to a different frontend.
              </div>}
              {evidence(data.topology, topology => topology.edges.length
                ? <><div>{topology.edges.length} relationships analyzed across up to {topology.edges.reduce((maxDepth, edge) => Math.max(maxDepth, edge.depth), 0)} hops. Calls between entities, runtime placement, and selected workload containment are included; other device/storage-only links are excluded. Arrows show relationship direction, including upstream and downstream calls; connections may include mixed-direction paths. Relationships establish topology, not causation.</div>{graph ? <BlastRadiusChart graph={graph} entityName={rootName} blastMode={blastMode} /> : <div role="alert">Blast-radius chart unavailable without a verified entity ID.</div>}<ul style={{ margin: "6px 0", paddingLeft: 20 }}>{(graph?.edges ?? []).map((edge, index) => <li key={`${edge.source}:${edge.target}:${edge.relationship}:${index}`}>Hop {edge.depth}: {edge.source === (data.entityId ?? context.entityId) ? rootName : edge.neighbor === edge.source ? edge.name : edge.source} → {edge.relationship} → {edge.target === (data.entityId ?? context.entityId) ? rootName : edge.neighbor === edge.target ? edge.name : edge.target} ({edge.target})</li>)}</ul>{graph && graph.shownRelatedNodes < graph.totalRelatedNodes && <div style={{ color: "rgba(255,255,255,0.52)", fontSize: 10 }}>The diagram/list omits {graph.totalRelatedNodes - graph.shownRelatedNodes} lower-priority entities and their unselected relationships.</div>}{topology.edgeBudgetReached && <div role="status" style={{ color: "#FBBF24", fontSize: 11 }}>Analysis reached the {topology.maxEdges}-relationship budget; additional eligible edges may remain unexplored. Narrow the selected entity scope to analyze its highest-signal dependencies.</div>}{topology.unexpandedFrontier && <div style={{ marginTop: 7 }}><span style={{ color: "rgba(255,255,255,0.58)", fontSize: 11 }}>Traversal stopped at {topology.maxHops} hops; frontier entities were not expanded.</span>{" "}<button onClick={() => setMaxHops(maxHops === DEFAULT_IMPACT_HOPS ? MAX_IMPACT_HOPS : DEFAULT_IMPACT_HOPS)} disabled={topology.edgeBudgetReached} style={{ background: "rgba(139,92,246,0.12)", border: "1px solid rgba(139,92,246,0.32)", borderRadius: 5, color: topology.edgeBudgetReached ? "rgba(255,255,255,0.35)" : "#C4B5FD", fontSize: 10, padding: "3px 7px", cursor: topology.edgeBudgetReached ? "not-allowed" : "pointer" }}>{maxHops === DEFAULT_IMPACT_HOPS ? `Explore deeper (up to ${MAX_IMPACT_HOPS} hops)` : `Return to ${DEFAULT_IMPACT_HOPS}-hop view`}</button></div>}</>
                : <div>No Smartscape relationships were returned for this entity and timeframe.</div>, "Smartscape evidence unavailable.")}
            </Card>}

            {rootId && data.topology.status === "available" && data.topology.data.edges.length > 0 && (
              <>
                <HopImpactCard
                  rootId={rootId}
                  topology={data.topology.data}
                  serviceCalls={data.serviceCalls.status === "available" ? data.serviceCalls.data : []}
                  serviceTraffic={data.serviceTraffic.status === "available" ? data.serviceTraffic.data : []}
                  serviceLatency={data.serviceLatency.status === "available" ? data.serviceLatency.data : []}
                  blastMode={blastMode}
                />
                <button data-impact-control aria-expanded={showHopAnalysis} aria-controls="impact-hop-analysis"
                  onClick={() => setShowHopAnalysis(open => !open)}
                  style={{ alignSelf: "flex-start", background: "rgba(139,92,246,0.12)", border: "1px solid rgba(139,92,246,0.32)", borderRadius: 6, color: "#C4B5FD", fontSize: 11, padding: "6px 10px", cursor: "pointer" }}>
                  {showHopAnalysis ? "Collapse hop analysis" : "Expand hop analysis"}
                </button>
                {showHopAnalysis && graph && <div id="impact-hop-analysis">
                  <ImpactHopAnalysis
                    context={{ ...context, entityId: data.entityId ?? context.entityId, ...(databaseService ? { entityField: "dt.smartscape.service", entityName: rootName } : {}) }}
                    topology={data.topology.data}
                    graph={graph}
                    serviceCalls={data.serviceCalls.status === "available" ? data.serviceCalls.data : []}
                    serviceTraffic={data.serviceTraffic.status === "available" ? data.serviceTraffic.data : []}
                  />
                </div>}
              </>
            )}

            {data.processes.status !== "unavailable" && <Card title="Host CPU contributors">
              {evidence(data.processes, processes => processes.length
                ? <><div>Top processes by observed average CPU on this host. Co-occurrence is not proof of causal attribution.</div><ul style={{ margin: "6px 0", paddingLeft: 20 }}>{processes.map(process => <li key={process.processId}>{process.processName}: process CPU {process.processCpu.toFixed(2)}% · host CPU {process.hostCpu.toFixed(2)}%.</li>)}</ul></>
                : <div>No process CPU series were returned for this host.</div>, "Process-level CPU evidence unavailable.")}
            </Card>}

            {data.serviceTraffic.status !== "unavailable" && <Card title="Service request and failure volume">
              {evidence(data.serviceTraffic, services => services.length
                ? <ul style={{ margin: "4px 0", paddingLeft: 20 }}>{services.map(service => <li key={service.serviceId}>{service.serviceName}: {countText(service.failures)} failed of {countText(service.requests)} requests{service.requests ? ` (${(100 * service.failures / service.requests).toFixed(2)}%)` : " (rate unavailable)"}.</li>)}</ul>
                : <div>No request metrics were returned for the selected or related services.</div>, "Service request metrics unavailable.")}
            </Card>}

            {data.serviceCalls.status !== "unavailable" && <Card title="Trace-observed service calls">
              {evidence(data.serviceCalls, calls => calls.length
                ? <><div>Client/server span parent-child links observed in traces. Request coverage is the share of the caller's distinct traced requests that include this callee; counts can be affected by trace sampling.</div><ul style={{ margin: "6px 0", paddingLeft: 20 }}>{calls.map((call, index) => <li key={`${call.callerId}:${call.calleeId}:${index}`}>{call.callerName} → {call.calleeName}: {percentText(call.observedRequests / call.callerRequests)} of caller requests ({countText(call.observedRequests)} of {countText(call.callerRequests)}) included this service; {countText(call.calls)} observed calls; {countText(call.failures)} failures across {countText(call.knownFailures)} calls with known failure status{call.knownFailures ? ` (${percentText(call.failures / call.knownFailures)} failed)` : ""}.</li>)}</ul></>
                : <div>No trace-linked calls between the selected service and its related services were returned.</div>, "Service call evidence unavailable.")}
            </Card>}

            {aovMetric && !context.conversionCounts && context.metric.metricKey !== "dt.frontend.user_action.duration" && !isFrontendErrorMetric(context) && <Card title="Revenue impact">
              <div>AOV is configured, but no comparable conversion cohort is linked to this entity's measured user exposure. Lost revenue is not estimated.</div>
            </Card>}
          </>}

          {!loading && !error && !data && <div role="alert">No impact evidence was produced.</div>}
          <Card title="Recommended next step">
            {priority === "critical" ? "Treat this as a critical threshold breach. Start with directly measured user/session evidence and the highest-confidence first-hop relationships, then validate the causal path in traces or Davis problem details." : priority === "warning" ? "Investigate the warning-level signal. Compare affected and baseline cohorts where available, and verify any suspected dependency in traces before attributing cause." : priority === "normal" ? "The selected value is within configured thresholds. Review the dependency and user evidence for residual risk before escalating." : "Set warning and critical thresholds, then use the measured user, service, and topology evidence above to prioritize remediation."}
          </Card>
        </div>
      </PopupWindow>
    </div>,
    document.body,
  );
}
