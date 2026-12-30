import { PopupWindow, PopupCloseButton } from "./PopupWindow";
import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useId, useMemo } from "react";
import { createPortal } from "react-dom";
import { getEnvironmentUrl } from "@dynatrace-sdk/app-environment";
import type { Assessment, AssessmentItem, Trend, HeatBucketDetail, PersonaId, HeatMetricConfig, FtrPillSettings, StripPillId } from "../types";
import type { DavisProblemsResult } from "../queries";
import { HotnessAssistButton, HotnessAssistPanel } from "./HotnessAssist";
import { HotnessForecastPanel } from "./HotnessForecastPanel";
import { HotnessCalendarPanel } from "./HotnessCalendarPanel";
import { ConversionExploreModal, DqlExploreModal, ExploreModal, resolveDeepDiveTarget } from "./ExploreModal";
import { buildConversionDrilldownQuery, buildDqlDrilldownQuery, buildEntityBreakdownQuery, resolveDqlTimeframeEnd } from "../queries";
import { metricEntityField } from "./DeepDiveData";
import { useDetailQuery } from "./SegmentQueryContext";
import { selectDeepDiveCandidates } from "../deepDiveAnalysis";
import { analyzeProblemBuckets } from "../problemAssessment";
import { DeepDivePanel } from "./DeepDivePanel";
import type { DeepDiveCandidate } from "./DeepDivePanel";
import { historySupportsRanking, investigationKey, rankInvestigations } from "../investigateNext";
import { useWatchpoints } from "./WatchpointContext";
import { WatchpointsOverview } from "./WatchpointViews";
import { LoadingSpinner } from "./LoadingSpinner";
import { STRIP_PILLS } from "../constants";

interface HealthReading { score: number; ts: number; }

interface AssessmentPanelProps {
  assessment: Assessment;
  isLoading: boolean;
  isPartial?: boolean;
  onForecast?: (item: AssessmentItem) => void;
  bucketMs?: number;
  persona?: PersonaId;
  personaLabel?: string;
  heatMetrics?: HeatMetricConfig[];
  deploymentBuckets?: boolean[] | null;
  davisProblemCounts?: number[] | null;
  davisProblems?: DavisProblemsResult | null;
  onUpdateThreshold?: (label: string, warn: number | undefined, crit: number | undefined) => void;
  healthReadings?: HealthReading[];
  getHotnessHistory?: (days: number) => Promise<number[]>;
  from?: string;
  to?: string;
  onZoomRange?: (from: string, to: string) => void;
  deepDiveRiskZ?: number;
  deepDiveLookback?: number;
  deepDiveAnalysisDays?: number;
  disableHistoricalTools?: boolean;
  ftrPills?: FtrPillSettings;
  stripPills?: { hidden: StripPillId[]; order?: StripPillId[] };
  globalHotspotPending?: boolean;
  onGlobalHotspotHandled?: () => void;
  onGhsClose?: () => void;
  appName?: string;
}

// ─── Drag hook ─────────────────────────────────────────────────────────────

function useDrag(initial: { x: number; y: number }) {
  const [pos, setPos] = useState(initial);
  const posRef = useRef(initial);
  posRef.current = pos;
  const dragging = useRef<{ startX: number; startY: number; posX: number; posY: number } | null>(null);

  const onDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = { startX: e.clientX, startY: e.clientY, posX: posRef.current.x, posY: posRef.current.y };
    const onMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      setPos({ x: dragging.current.posX + ev.clientX - dragging.current.startX, y: dragging.current.posY + ev.clientY - dragging.current.startY });
    };
    const onUp = () => { dragging.current = null; document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp); };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, []);

  return { pos, onDragStart };
}

// ─── PDF export helpers ──────────────────────────────────────────────────────

function htmlEsc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function printPanel(title: string, bodyHtml: string) {
  const w = window.open("", "_blank");
  if (!w) return;
  w.document.write(`<!DOCTYPE html><html><head><title>${title}</title><style>body{font-family:Arial,sans-serif;padding:28px;color:#111;line-height:1.65}h1{font-size:20px;margin:0 0 4px}h3{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:#555;margin:18px 0 6px}p,li{font-size:13px;margin:4px 0}pre{font-size:12px;white-space:pre-wrap;line-height:1.65;background:#f5f5f5;padding:14px;border-radius:4px;border:1px solid #ddd}.meta{font-size:11px;color:#888;margin-bottom:18px}.card{padding:10px 14px;margin:6px 0;border-radius:4px;border-left:4px solid #ccc}.card-high{border-left-color:#ef4444;background:#fff5f5}.card-medium{border-left-color:#f59e0b;background:#fffbf0}.card-low{border-left-color:#10b981;background:#f0fdf8}.card-title{font-weight:700;font-size:13px}.card-reason{font-size:11px;color:#555;margin-top:3px}@media print{body{padding:0}}</style></head><body>${bodyHtml}<script>window.onload=function(){window.print()}<\/script></body></html>`);
  w.document.close();
}

// ─── Shared helpers ─────────────────────────────────────────────────────────

function TrendArrow({ trend, pct }: { trend?: Trend; pct?: number }) {
  if (!trend || trend === "stable") return <span style={{ color: "rgba(255,255,255,0.35)", fontSize: 11 }}>{String.fromCharCode(8212)} stable</span>;
  const up = trend === "up";
  return (
    <span style={{ color: up ? "#F87171" : "#34D399", fontSize: 11, fontWeight: 600 }}>
      {up ? String.fromCharCode(8593) : String.fromCharCode(8595)}{pct !== undefined ? ` ${Math.abs(pct).toFixed(1)}%` : ""}
    </span>
  );
}

function SeverityDot({ severity }: { severity: "red" | "yellow" | "green" }) {
  const colors = { red: "#EF4444", yellow: "#F59E0B", green: "#10B981" };
  const c = colors[severity];
  return <div style={{ width: 8, height: 8, borderRadius: "50%", background: c, flexShrink: 0, boxShadow: `0 0 6px ${c}60` }} />;
}

function AppButton({ label, onClick, color = "#4589FF" }: { label: string; onClick: () => void; color?: string }) {
  const [hover, setHover] = useState(false);
  return (
    <button
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      style={{ background: hover ? `${color}30` : `${color}18`, border: `1px solid ${color}50`, borderRadius: 5, color, fontSize: 11, fontWeight: 600, padding: "4px 10px", cursor: "pointer", transition: "all 0.15s", whiteSpace: "nowrap" }}
    >
      {String.fromCharCode(8599)} {label}
    </button>
  );
}

// ─── Bucket Diagnosis Panel ─────────────────────────────────────────────────

function BucketDiagPanel({
  detail, bucketLabel, pos, onDragStart, onClose, heatMetrics, personaLabel, intervalMinutes, from, to, deepDiveRiskZ, deepDiveLookback, ftrPills,
}: {
  detail: HeatBucketDetail; bucketLabel: string;
  pos: { x: number; y: number };
  onDragStart: (e: React.MouseEvent<HTMLDivElement>) => void;
  onClose: () => void;
  heatMetrics?: HeatMetricConfig[];
  personaLabel: string;
  intervalMinutes?: number;
  from?: string;
  to?: string;
  deepDiveRiskZ: number;
  deepDiveLookback: number;
  ftrPills?: FtrPillSettings;
  appName?: string;
}) {
  const [exploreMetric, setExploreMetric] = useState<
    | { kind: "metric"; key: string; label: string; bucketRange?: HeatBucketDetail["metrics"][number]["bucketRange"]; dimensionConfig?: { dimensions: string; label?: string }; drilldownLinkTemplate?: string }
    | { kind: "dql"; query: string; metric: HeatMetricConfig; bucketRange?: HeatBucketDetail["metrics"][number]["bucketRange"] }
    | { kind: "conversion"; metric: HeatMetricConfig; bucketRange?: HeatBucketDetail["metrics"][number]["bucketRange"] }
    | null
  >(null);

  const execute = useDetailQuery();
  const [contributors, setContributors] = useState<{ name: string; labels: string[]; entityId?: string }[] | null>(null);
  const [contributorsLoading, setContributorsLoading] = useState(false);
  useEffect(() => {
    if (!from || !to || !heatMetrics) return;
    const hotMetrics = detail.metrics.filter(m => m.zScore > 0 && !m.isTraffic);
    if (hotMetrics.length < 2) return;
    let active = true;
    setContributorsLoading(true);
    async function run() {
      const entityMap = new Map<string, { labels: string[]; entityId?: string }>();
      await Promise.all(hotMetrics.map(async m => {
        const fullMetric = heatMetrics!.find(hm => hm.label === m.label);
        if (!fullMetric) return;
        const entityField = metricEntityField(fullMetric.metricKey);
        if (!entityField) return;
        const dimension = fullMetric.dimensionConfig?.dimensions ?? entityField;
        try {
          const query = buildEntityBreakdownQuery(fullMetric.metricKey, entityField, from!, to!, 1, dimension, fullMetric);
          const records = await execute(query);
          for (const rec of records) {
            if (typeof rec.displayName === "string" && rec.displayName) {
              const existing = entityMap.get(rec.displayName);
              const eid = typeof rec.entityId === "string" ? rec.entityId : undefined;
              if (existing) { if (!existing.labels.includes(m.label)) existing.labels.push(m.label); }
              else entityMap.set(rec.displayName, { labels: [m.label], entityId: eid });
            }
          }
        } catch { /* skip failed queries */ }
      }));
      return [...entityMap.entries()]
        .filter(([, v]) => v.labels.length >= 2)
        .sort((a, b) => b[1].labels.length - a[1].labels.length)
        .slice(0, 5)
        .map(([name, v]) => ({ name, labels: v.labels, entityId: v.entityId }));
    }
    run()
      .then(result => { if (active) setContributors(result); })
      .catch(() => { if (active) setContributors([]); })
      .finally(() => { if (active) setContributorsLoading(false); });
    return () => { active = false; };
  }, [detail, from, to, heatMetrics, execute]);

  // Compute analysis days based on timeframe
  const computedAnalysisDays = calculateDeepDiveAnalysisDays(from ?? "now()-2h", to ?? "now()");
  
  const levelColor = (z: number) => z >= 2.5 ? "#FF073A" : z >= 1.5 ? "#FF3D9A" : z >= 0.75 ? "#FFF04D" : "#4589FF";
  const levelLabel = (z: number) => z >= 2.5 ? "Critical Spike" : z >= 1.5 ? "Warm" : z >= 0.75 ? "Elevated" : "Normal";

  // Severity rank: 0=normal, 1=elevated, 2=warm, 3=critical
  const severityRank = (color: string) =>
    color === "#FF073A" ? 3 : color === "#FF3D9A" ? 2 : color === "#FFF04D" ? 1 : 0;

  const thresholdColor = (label: string, value: number): string | null => {
    if (!heatMetrics || !intervalMinutes) return null;
    const cfg = heatMetrics.find((m) => m.label === label);
    if (!cfg) return null;
    const inverted = cfg.warningThreshold !== undefined && cfg.criticalThreshold !== undefined && cfg.warningThreshold > cfg.criticalThreshold;
    if (inverted) {
      // High is good — alert when value falls BELOW threshold (no bucket-time scaling for non-count metrics)
      if (cfg.criticalThreshold != null && value <= cfg.criticalThreshold) return "#FF073A";
      if (cfg.warningThreshold != null && value <= cfg.warningThreshold) return "#FFF04D";
      return "#10B981";
    } else {
      const scale = cfg.thresholdBucketHours ? intervalMinutes / (cfg.thresholdBucketHours * 60) : 1;
      const warn = cfg.warningThreshold != null ? cfg.warningThreshold * scale : null;
      const crit = cfg.criticalThreshold != null ? cfg.criticalThreshold * scale : null;
      if (crit != null && value >= crit) return "#FF073A";
      if (warn != null && value >= warn) return "#FFF04D";
    }
    return null;
  };

  const metricColor = (label: string, value: number, zScore: number, isTraffic?: boolean): string => {
    if (isTraffic) return "#4589FF";
    const zColor = zScore <= 0 ? "#10B981" : levelColor(zScore);
    const tColor = thresholdColor(label, value);
    if (!tColor) return zColor;
    const config = heatMetrics?.find((metric) => metric.label === label);
    if (config?.warningThreshold !== undefined && config.criticalThreshold !== undefined && config.warningThreshold > config.criticalThreshold) return tColor;
    return severityRank(tColor) > severityRank(zColor) ? tColor : zColor;
  };

  const lc = levelColor(detail.zScore);
  const perfMetrics = detail.metrics.filter((m) => !m.isTraffic && m.zScore > 0 && thresholdColor(m.label, m.value) !== "#10B981").sort((a, b) => b.zScore - a.zScore);

  return createPortal(
    <PopupWindow style={{
      position: "fixed", left: pos.x, top: pos.y, zIndex: 9990, width: 380,
      background: "rgba(14,18,36,0.97)", border: `1px solid ${lc}35`,
      borderRadius: 14, boxShadow: "0 16px 60px rgba(0,0,0,0.75)",
      fontFamily: '"Inter",system-ui,sans-serif', color: "#e8eeff",
      backdropFilter: "blur(14px)", display: "flex", flexDirection: "column",
      maxHeight: "min(520px, 85vh)",
    }}>
      {/* Drag header — fixed, never scrolls */}
      <div onMouseDown={onDragStart} style={{
        cursor: "grab", padding: "11px 16px 10px", userSelect: "none",
        borderBottom: `1px solid ${lc}20`, flexShrink: 0,
        display: "flex", alignItems: "center", justifyContent: "space-between",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 16 }}>🔎</span>
          <span style={{ fontSize: 14, fontWeight: 800 }}>Bucket {detail.bucketIndex + 1} {String.fromCharCode(183)} Why is this hot?</span>
        </div>
        <PopupCloseButton onClick={onClose} style={{ background: "none", border: "none", color: "rgba(255,255,255,0.45)", fontSize: 20, cursor: "pointer", padding: "0 3px", lineHeight: 1 }}>{String.fromCharCode(215)}</PopupCloseButton>
      </div>

      {/* Scrollable body */}
      <div style={{ overflowY: "auto", flex: 1, minHeight: 0 }}>

      {/* Z-score summary */}
      <div style={{ padding: "12px 16px 10px", borderBottom: `1px solid rgba(255,255,255,0.05)`, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div>
          <div style={{ fontSize: 30, fontWeight: 900, color: lc, lineHeight: 1 }}>Z={detail.zScore.toFixed(2)}</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: lc, marginTop: 2 }}>{levelLabel(detail.zScore)}</div>
          {perfMetrics.length > 0 && (
            <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", marginTop: 5 }}>
              Primary driver: <span style={{ fontWeight: 700, color: lc }}>{perfMetrics[0].label}</span> (+{perfMetrics[0].zScore.toFixed(1)}{String.fromCharCode(963)})
            </div>
          )}
          {(() => {
            const br = detail.metrics.find(m => m.bucketRange)?.bucketRange;
            if (!br) return null;
            const f = parseDqlTime(br.from);
            const t = parseDqlTime(br.to);
            return (
              <div style={{ fontSize: 10, color: "rgba(255,255,255,0.35)", marginTop: 4 }}>
                {fmtZoomTime(f)} {String.fromCharCode(8212)} {fmtZoomTime(t)}
              </div>
            );
          })()}
        </div>
        <div style={{ textAlign: "right", fontSize: 10, color: "rgba(255,255,255,0.3)" }}>
          {bucketLabel} bucket<br />#{detail.bucketIndex + 1}
        </div>
      </div>

      {/* Metric rows */}
      <div style={{ padding: "12px 16px 16px" }}>
        {detail.metrics.length === 0 && (
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", textAlign: "center", padding: "12px 0" }}>
            No per-metric breakdown available for this persona.
          </div>
        )}
        {[...detail.metrics].sort((a, b) => b.zScore - a.zScore).map((m, i) => {
          const barColor = metricColor(m.label, m.value, m.zScore, m.isTraffic);
          const metric = heatMetrics?.find((hm) => hm.label === m.label);
          const dqlDrilldown = metric && (metric.type === "dql" || metric.dqlQuery?.trim())
            ? buildDqlDrilldownQuery(metric, from ?? "now()-2h", to ?? "now()", `${intervalMinutes ?? 5}m`)
            : undefined;
          const conversionDimensions = metric?.dimensionConfig?.dimensions?.trim() || "dimension";
          const conversion = metric && !dqlDrilldown && !!buildConversionDrilldownQuery(metric, conversionDimensions, from ?? "now()-2h", to ?? "now()", `${intervalMinutes ?? 5}m`);
          const isPercentage = !!conversion || metric?.displayUnit === "pct" || metric?.displaySuffix?.trim() === "%";
          const barW = isPercentage ? Math.max(0, Math.min(100, m.value)) : m.zScore === 0
            ? (m.value >= 0 && m.value <= 1 ? Math.round(m.value * 100) : 25)
            : Math.min(100, Math.abs(m.zScore) / 3 * 100);
          const canExplore = !!dqlDrilldown || conversion || (!m.isTraffic && !!m.metricKey && !(metric?.type === "dql" || metric?.dqlQuery?.trim()));
          const hasAppLink = !!m.exploreAppPath;
          const openAppLink = () => {
            try { window.open(`${getEnvironmentUrl()}/ui/apps/${m.exploreAppPath}`, "_blank"); }
            catch { window.open(`/ui/apps/${m.exploreAppPath}`, "_blank"); }
          };
          return (
            <div key={i} style={{ marginBottom: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 4, marginBottom: 3 }}>
                <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: "rgba(255,255,255,0.8)" }}>{m.label}</span>
                  {canExplore && (
                    <button
                      onClick={() => {
                        if (dqlDrilldown && metric) {
                          setExploreMetric({ kind: "dql", query: dqlDrilldown, metric, bucketRange: m.bucketRange });
                        } else if (conversion && metric) {
                          setExploreMetric({ kind: "conversion", metric, bucketRange: m.bucketRange });
                        } else if (m.metricKey) {
                          const key = metric?.metricKey === "dt.service.request.failure_count" && metric.type === "ratio" && metric.denominatorKey === "dt.service.request.count"
                            ? "dt.service.request.failure_rate"
                            : m.metricKey === "dt.service.response.time" ? "dt.service.request.response_time" : m.metricKey;
                          setExploreMetric({ kind: "metric", key, label: m.label, bucketRange: m.bucketRange, dimensionConfig: metric?.dimensionConfig, drilldownLinkTemplate: metric?.drilldownLinkTemplate });
                        }
                      }}
                      title={"Follow the red " + String.fromCharCode(8212) + " see impacted entities"}
                      aria-label={`Follow the Red for ${m.label}`}
                      style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.4)", borderRadius: 4, color: "#a9ceff", fontSize: 11, fontWeight: 600, padding: "2px 6px", cursor: "pointer", lineHeight: 1.4 }}
                    >Follow the Red {String.fromCharCode(8599)}</button>
                  )}
                  {hasAppLink && (
                    <button
                      onClick={openAppLink}
                      title={"Open " + m.label + " in app"}
                      aria-label={`Open ${m.label} in its configured app`}
                      style={{ background: "rgba(124,58,237,0.12)", border: "1px solid rgba(124,58,237,0.25)", borderRadius: 4, color: "#c084fc", fontSize: 10, padding: "1px 5px", cursor: "pointer", lineHeight: 1.4 }}
                    >{String.fromCharCode(8599)}</button>
                  )}
                </div>
                <span style={{ fontSize: 12, fontWeight: 700, color: barColor }}>{m.displayValue}</span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div aria-label={isPercentage ? `${m.label} percentage: ${m.displayValue}` : undefined} style={{ flex: 1, height: 4, background: "rgba(255,255,255,0.08)", borderRadius: 2, overflow: "hidden" }}>
                  <div style={{ width: `${barW}%`, height: "100%", background: barColor, borderRadius: 2, transition: "width 0.3s" }} />
                </div>
                <span style={{ fontSize: 11, color: barColor, width: 42, textAlign: "right", fontWeight: 600 }}>
                  {m.zScore > 0 ? "+" : ""}{m.zScore.toFixed(1)}{String.fromCharCode(963)}
                </span>
              </div>
              <div style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", marginTop: 2 }}>
                {m.isTraffic ? <>traffic volume vs avg</> : m.zScore > 0 ? <>{m.inverted ? String.fromCharCode(8595) : String.fromCharCode(8593)} {m.inverted ? "lower" : "higher"} than avg {String.fromCharCode(8212)} {barColor === "#10B981" ? "within threshold" : "investigate"}</> : <>{String.fromCharCode(10003)} within normal range</>}
              </div>
              {canExplore && !m.bucketRange && <div style={{ fontSize: 10, color: "#fbbf24", marginTop: 2 }}>Bucket timestamps unavailable; Follow the Red uses the full timeframe.</div>}
            </div>
          );
        })}
        {exploreMetric?.kind === "metric" && (
          <ExploreModal
            metricKey={exploreMetric.key}
            metricLabel={exploreMetric.label}
            personaLabel={personaLabel}
            from={from ?? "now()-2h"}
            to={to ?? "now()"}
            dimensionConfig={exploreMetric.dimensionConfig}
            drilldownLinkTemplate={exploreMetric.drilldownLinkTemplate}
            heatMetrics={heatMetrics}
            bucketIndex={detail.bucketIndex}
            bucketMs={(intervalMinutes ?? 5) * 60000}
            bucketFrom={exploreMetric.bucketRange?.from}
            bucketTo={exploreMetric.bucketRange?.to}
            riskZ={deepDiveRiskZ}
            lookback={deepDiveLookback}
            analysisDays={computedAnalysisDays}
            ftrPills={ftrPills}
            onClose={() => setExploreMetric(null)}
          />
        )}
        {exploreMetric?.kind === "dql" && (
          <DqlExploreModal query={exploreMetric.query} metric={exploreMetric.metric} personaLabel={personaLabel} from={from ?? "now()-2h"} to={to ?? "now()"} bucketFrom={exploreMetric.bucketRange?.from} bucketTo={exploreMetric.bucketRange?.to} onClose={() => setExploreMetric(null)} heatMetrics={heatMetrics} bucketIndex={detail.bucketIndex} bucketMs={(intervalMinutes ?? 5) * 60000} riskZ={deepDiveRiskZ} lookback={deepDiveLookback} analysisDays={computedAnalysisDays} ftrPills={ftrPills} />
        )}
        {exploreMetric?.kind === "conversion" && <ConversionExploreModal metric={exploreMetric.metric} personaLabel={personaLabel} from={from ?? "now()-2h"} to={to ?? "now()"} bucketFrom={exploreMetric.bucketRange?.from} bucketTo={exploreMetric.bucketRange?.to} interval={`${intervalMinutes ?? 5}m`} onClose={() => setExploreMetric(null)} heatMetrics={heatMetrics} bucketIndex={detail.bucketIndex} bucketMs={(intervalMinutes ?? 5) * 60000} riskZ={deepDiveRiskZ} lookback={deepDiveLookback} analysisDays={computedAnalysisDays} ftrPills={ftrPills} />}
      </div>
      {/* Concurrent signals — other metrics also elevated in this bucket */}
      {(() => {
        const concurrent = detail.metrics.filter(m => !m.isTraffic && m.zScore >= 0.75).sort((a, b) => b.zScore - a.zScore);
        if (concurrent.length < 2) return null;
        return (
          <div style={{ padding: "10px 16px 14px", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
            <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" as const, color: "rgba(255,255,255,0.3)", marginBottom: 7 }}>
              Concurrent signals ({concurrent.length})
            </div>
            <div style={{ display: "flex", flexWrap: "wrap" as const, gap: 5 }}>
              {concurrent.map((m, i) => {
                const col = m.zScore >= 2.5 ? "#FF073A" : m.zScore >= 1.5 ? "#FF3D9A" : "#FFF04D";
                const metric = heatMetrics?.find(hm => hm.label === m.label);
                const canDrill = !!m.metricKey;
                const handleChipClick = () => {
                  if (!m.metricKey) return;
                  if (metric && (metric.type === "dql" || metric.dqlQuery?.trim())) {
                    const q = buildDqlDrilldownQuery(metric, from ?? "now()-2h", to ?? "now()", `${intervalMinutes ?? 5}m`);
                    if (q) { setExploreMetric({ kind: "dql", query: q, metric, bucketRange: m.bucketRange }); return; }
                  }
                  if (metric && buildConversionDrilldownQuery(metric, metric.dimensionConfig?.dimensions?.trim() || "dimension", from ?? "now()-2h", to ?? "now()", `${intervalMinutes ?? 5}m`)) {
                    setExploreMetric({ kind: "conversion", metric, bucketRange: m.bucketRange }); return;
                  }
                  const key = metric?.metricKey === "dt.service.request.failure_count" && metric.type === "ratio" && metric.denominatorKey === "dt.service.request.count"
                    ? "dt.service.request.failure_rate"
                    : m.metricKey === "dt.service.response.time" ? "dt.service.request.response_time" : m.metricKey;
                  setExploreMetric({ kind: "metric", key, label: m.label, bucketRange: m.bucketRange, dimensionConfig: metric?.dimensionConfig, drilldownLinkTemplate: metric?.drilldownLinkTemplate });
                };
                return canDrill ? (
                  <button key={i} title={`Follow the Red for ${m.label}`} onClick={handleChipClick}
                    style={{ fontSize: 11, padding: "3px 8px", borderRadius: 4, background: `${col}18`, border: `1px solid ${col}45`, color: col, fontWeight: 600, cursor: "pointer" }}>
                    {m.label} +{m.zScore.toFixed(1)}{String.fromCharCode(963)} {String.fromCharCode(8599)}
                  </button>
                ) : (
                  <span key={i} style={{ fontSize: 11, padding: "3px 8px", borderRadius: 4, background: `${col}18`, border: `1px solid ${col}45`, color: col, fontWeight: 600 }}>
                    {m.label} +{m.zScore.toFixed(1)}{String.fromCharCode(963)}
                  </span>
                );
              })}
            </div>
            {concurrent.length >= 3 && (
              <div style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", marginTop: 6 }}>Multiple signals elevated {String.fromCharCode(8212)} likely cascade or systemic event.</div>
            )}
          </div>
        );
      })()}
      {/* Top contributors across metrics */}
      {contributorsLoading && (
        <div style={{ borderTop: "1px solid rgba(255,255,255,0.06)" }}>
          <LoadingSpinner message="Analyzing top contributors…" size="sm" padding={16} />
        </div>
      )}
      {!contributorsLoading && contributors && contributors.length > 0 && (
        <div style={{ padding: "10px 16px 14px", borderTop: "1px solid rgba(255,255,255,0.06)" }}>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" as const, color: "rgba(255,255,255,0.3)", marginBottom: 7 }}>
            Top Contributors (across metrics)
          </div>
          {contributors.map((c, i) => (
            <div key={i} style={{ marginBottom: 7, fontSize: 11 }}>
              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 5 }}>
                <span style={{ color: "rgba(255,255,255,0.4)" }}>{i + 1}.</span>
                {c.entityId ? (
                  <button
                    onClick={() => { try { window.open(`${getEnvironmentUrl()}/ui/entity/${c.entityId}`, "_blank"); } catch { window.open(`/ui/entity/${c.entityId}`, "_blank"); }}}
                    title={`Open ${c.name} in Dynatrace`}
                    style={{ background: "none", border: "none", color: "#a9ceff", fontWeight: 600, cursor: "pointer", padding: 0, fontSize: 11, textDecoration: "underline", textDecorationStyle: "dotted" as const }}
                  >{c.name}</button>
                ) : (
                  <span style={{ color: "#C9D8F0", fontWeight: 600 }}>{c.name}</span>
                )}
                {c.entityId?.startsWith("SERVICE-") && c.labels.some(l => /error|fail/i.test(l)) && (
                  <button
                    onClick={() => { try { window.open(`${getEnvironmentUrl()}/ui/apps/dynatrace.distributed-tracing/?entityId=${c.entityId}`, "_blank"); } catch { window.open(`/ui/apps/dynatrace.distributed-tracing/?entityId=${c.entityId}`, "_blank"); }}}
                    title="Open distributed traces for this service"
                    style={{ background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 3, color: "#a9ceff", fontSize: 10, padding: "1px 5px", cursor: "pointer", lineHeight: 1.4 }}
                  >Traces {String.fromCharCode(8599)}</button>
                )}
              </div>
              <div style={{ color: "rgba(255,255,255,0.3)", marginTop: 2 }}>{c.labels.length} metrics: {c.labels.join(", ")}</div>
            </div>
          ))}
        </div>
      )}
      </div>{/* end scrollable body */}
    </PopupWindow>,
    document.body
  );
}

// ─── Clickable Heat Strip ─────────────────────────────────────────────────

function parseDqlTime(s: string): number {
  // Strip DQL quoting if present (e.g. `"2026-09-30T10:11:00Z"` → ISO string)
  const cleaned = s.replace(/^"|"$/g, "");
  if (!cleaned || cleaned === "now()") return Date.now();
  const m = cleaned.match(/^now\(\)-(\d+)([mhd])$/);
  if (m) {
    const n = parseInt(m[1]);
    const mult = m[2] === "m" ? 60000 : m[2] === "h" ? 3600000 : 86400000;
    return Date.now() - n * mult;
  }
  const d = new Date(cleaned);
  return isNaN(d.getTime()) ? Date.now() : d.getTime();
}

function calculateDeepDiveAnalysisDays(from: string, to: string): number {
  const start = parseDqlTime(from);
  const end = parseDqlTime(to);
  const durationMs = end - start;
  const durationDays = durationMs / 86400000;
  
  // Scale analysis window based on selected timeframe to avoid excessive data scanning
  if (durationDays <= 0.1) return 1;         // Last 2 hours → analyze last 1 day
  if (durationDays <= 0.5) return 2;         // Last 12 hours → analyze last 2 days
  if (durationDays <= 1) return 3;           // Last 24 hours → analyze last 3 days
  if (durationDays <= 2) return 5;           // Last 2 days → analyze last 5 days
  if (durationDays <= 7) return 14;          // Last 7 days → analyze last 14 days
  if (durationDays <= 14) return 21;         // Last 14 days → analyze last 21 days
  return 30;                                 // 30+ days → analyze full 30 days
}

function fmtZoomTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function fmtDuration(ms: number): string {
  if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
  if (ms < 86400000) return `${(ms / 3600000).toFixed(1)}h`;
  return `${(ms / 86400000).toFixed(1)}d`;
}

function ClickableHeatStrip({
  scores, bucketDetails, bucketLabel, selectedBucket, onSelectBucket, onAssist, onDeepDive, onForecast, onCalendar, onHotspot, onQuietNow, onPattern, onBriefing, onWorstBucket, onWhatNow, onHandoff, deploymentBuckets, davisProblemCounts, davisProblems, flashBucket, onZoomRange, visible, pillOrder,
}: {
  scores: number[]; bucketLabel: string; selectedBucket: number | null;
  bucketDetails: HeatBucketDetail[];
  onSelectBucket: (i: number | null) => void;
  onAssist?: () => void;
  onDeepDive?: () => void;
  onForecast?: () => void;
  onCalendar?: () => void;
  onHotspot?: () => void;
  onQuietNow?: () => void;
  onPattern?: () => void;
  onBriefing?: () => void;
  onWorstBucket?: () => void;
  onWhatNow?: () => void;
  onHandoff?: () => void;
  persona?: PersonaId;
  deploymentBuckets?: boolean[] | null;
  davisProblemCounts?: number[] | null;
  davisProblems?: DavisProblemsResult | null;
  flashBucket?: number | null;
  onZoomRange?: (from: string, to: string) => void;
  visible: boolean;
  pillOrder?: StripPillId[];
}) {
  if (scores.length < 2) return null;
  const maxZ = Math.max(...scores, 1);
  const barColor = (z: number) => z >= 2.5 ? "#FF073A" : z >= 1.5 ? "#FF3D9A" : z >= 0.75 ? "#FFF04D" : "#4589FF";

  const [forecastHover, setForecastHover] = useState(false);
  const [calHover, setCalHover] = useState(false);
  const hasDeployments = deploymentBuckets && deploymentBuckets.some(Boolean);
  const hasDavisProblems = davisProblemCounts && davisProblemCounts.some((c) => c > 0);

  // Drag-to-select range state
  const [dragStart, setDragStart] = useState<number | null>(null);
  const [dragEnd, setDragEnd] = useState<number | null>(null);
  const isDragging = dragStart !== null && dragEnd !== null;
  const rangeMin = isDragging ? Math.min(dragStart, dragEnd) : null;
  const rangeMax = isDragging ? Math.max(dragStart, dragEnd) : null;
  const isRange = isDragging && dragStart !== dragEnd;

  // Zoom popup: shown after drag release when range > 1 bucket
  const [zoomPopup, setZoomPopup] = useState<{ startBucket: number; endBucket: number } | null>(null);

  const zoomBounds = (start: number, end: number) => {
    const first = bucketDetails[start]?.metrics.find(metric => metric.bucketRange)?.bucketRange;
    const last = bucketDetails[end]?.metrics.find(metric => metric.bucketRange)?.bucketRange;
    if (!first || !last) return null;
    return { from: parseDqlTime(first.from), to: parseDqlTime(last.to) };
  };

  useEffect(() => {
    const handleMouseUp = () => {
      if (dragStart !== null && dragEnd !== null) {
        if (dragStart === dragEnd) {
          onSelectBucket(selectedBucket === dragStart ? null : dragStart);
        } else {
          // Show zoom popup instead of immediately drilling in
          setZoomPopup({ startBucket: Math.min(dragStart, dragEnd), endBucket: Math.max(dragStart, dragEnd) });
        }
      }
      setDragStart(null);
      setDragEnd(null);
    };
    window.addEventListener("mouseup", handleMouseUp);
    return () => window.removeEventListener("mouseup", handleMouseUp);
  }, [dragStart, dragEnd, selectedBucket]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleZoomConfirm = () => {
    if (!zoomPopup || !onZoomRange) return;
    const bounds = zoomBounds(zoomPopup.startBucket, zoomPopup.endBucket);
    if (!bounds) return;
    onZoomRange(new Date(bounds.from).toISOString(), new Date(bounds.to).toISOString());
    setZoomPopup(null);
  };

  // Dense view: use dots instead of numbers when bars are too narrow to show text
  const useDots = scores.length > 30;
  const problemDotSize = (count: number) => count >= 10 ? 7 : count >= 5 ? 6 : count >= 2 ? 5 : 4;

  // Active range: live drag OR zoom popup waiting for confirmation
  const activeMin = zoomPopup ? zoomPopup.startBucket : rangeMin;
  const activeMax = zoomPopup ? zoomPopup.endBucket : rangeMax;
  const hasActiveRange = activeMin !== null && activeMax !== null;

  // Measure exact column positions from the DOM — no CSS calc guessing
  const barsRef = useRef<HTMLDivElement>(null);
  const [overlayPos, setOverlayPos] = useState<{ left: number; width: number } | null>(null);

  useLayoutEffect(() => {
    if (activeMin === null || activeMax === null) { setOverlayPos(null); return; }
    const container = barsRef.current;
    if (!container) { setOverlayPos(null); return; }
    const cols = container.children as HTMLCollectionOf<HTMLElement>;
    const startEl = cols[activeMin];
    const endEl = cols[activeMax];
    if (!startEl || !endEl) { setOverlayPos(null); return; }
    const cRect = container.getBoundingClientRect();
    const left = startEl.getBoundingClientRect().left - cRect.left;
    const right = endEl.getBoundingClientRect().right - cRect.left;
    setOverlayPos((prev) => {
      const next = { left, width: right - left };
      if (prev && prev.left === next.left && prev.width === next.width) return prev;
      return next;
    });
  }, [activeMin, activeMax, visible]);

  return (
    <div style={{ marginBottom: 20 }}>
      {/* Header row */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 6 }}>
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.35)" }}>
            Activity Heat {String.fromCharCode(183)} {bucketLabel} buckets
          </span>
          <span style={{ fontSize: 11, color: "rgba(255,255,255,0.55)" }}>Select a bucket to investigate {String.fromCharCode(183)} drag to zoom ({scores.length} intervals)</span>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(pillOrder ?? STRIP_PILLS.map(p => p.id)).map(id => {
            if (id === "hotspot") return onHotspot ? <button key="hotspot" onClick={onHotspot} style={{ background: "rgba(255,73,154,0.15)", border: "1px solid rgba(255,73,154,0.5)", borderRadius: 6, color: "#FF3D9A", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer" }} title="Auto-select hottest bucket and open FTR for the top deviated metric">🔥 Hotspot</button> : null;
            if (id === "quietNow") return onQuietNow ? <button key="quietNow" onClick={onQuietNow} style={{ background: "rgba(52,211,153,0.12)", border: "1px solid rgba(52,211,153,0.4)", borderRadius: 6, color: "#34D399", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer" }} title="Open FTR for the most-recovered metric in the quietest bucket">🌙 Quiet Now</button> : null;
            if (id === "worstBuckets") return onWorstBucket ? <button key="worstBuckets" onClick={onWorstBucket} style={{ background: "rgba(251,191,36,0.12)", border: "1px solid rgba(251,191,36,0.4)", borderRadius: 6, color: "#FBBF24", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer" }} title="Show top 5 hottest buckets with their primary drivers">📊 Worst Buckets</button> : null;
            if (id === "patterns") return onPattern ? <button key="patterns" onClick={onPattern} style={{ background: "rgba(139,92,246,0.12)", border: "1px solid rgba(139,92,246,0.4)", borderRadius: 6, color: "#a78bfa", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer" }} title="Open All-Bucket Patterns analysis">🗂 Patterns</button> : null;
            if (id === "briefing") return onBriefing ? <button key="briefing" onClick={onBriefing} style={{ background: "rgba(99,102,241,0.12)", border: "1px solid rgba(99,102,241,0.4)", borderRadius: 6, color: "#818cf8", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer" }} title="Assessment summary briefing">📋 Briefing</button> : null;
            if (id === "whatNow") return onWhatNow ? <button key="whatNow" onClick={onWhatNow} style={{ background: "rgba(16,185,129,0.12)", border: "1px solid rgba(16,185,129,0.45)", borderRadius: 6, color: "#10b981", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer" }} title="Suggested next actions based on current findings">🧭 What Now?</button> : null;
            if (id === "handoff") return onHandoff ? <button key="handoff" onClick={onHandoff} style={{ background: "rgba(234,179,8,0.12)", border: "1px solid rgba(234,179,8,0.4)", borderRadius: 6, color: "#eab308", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer" }} title="Generate shift handoff summary for Slack">📤 Handoff</button> : null;
            if (id === "deepDive") return onDeepDive ? <button key="deepDive" onClick={onDeepDive} style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.5)", borderRadius: 6, color: "#7ab4ff", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer" }}><span aria-hidden="true">🔬</span> Deep Dive</button> : null;
            if (id === "hotnessAssist") return onAssist ? <HotnessAssistButton key="hotnessAssist" onClick={onAssist} /> : null;
            if (id === "heatmap") return onCalendar ? (
              <button key="heatmap" onClick={onCalendar} onMouseEnter={() => setCalHover(true)} onMouseLeave={() => setCalHover(false)} style={{ display: "flex", alignItems: "center", gap: 5, background: calHover ? "rgba(69,137,255,0.28)" : "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.5)", borderRadius: 6, color: "#7ab4ff", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer", transition: "all 0.15s" }}>📅 Heatmap</button>
            ) : null;
            if (id === "forecast") return onForecast ? (
              <button key="forecast" onClick={onForecast} onMouseEnter={() => setForecastHover(true)} onMouseLeave={() => setForecastHover(false)} style={{ display: "flex", alignItems: "center", gap: 5, background: forecastHover ? "rgba(69,137,255,0.28)" : "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.5)", borderRadius: 6, color: "#7ab4ff", fontSize: 11, fontWeight: 700, padding: "4px 10px", cursor: "pointer", transition: "all 0.15s" }}>📈 Forecast</button>
            ) : null;
            return null;
          })}
        </div>
      </div>

      {/* Bars — marker zone (16px) sits above bar area so spikes never overlap markers */}
      <style>{`@keyframes heatbar-grow { from { transform: scaleY(0); } to { transform: scaleY(1); } } @keyframes hotBarGrow { from { transform: scaleY(0); } to { transform: scaleY(1); } }`}</style>
      <div style={{ position: "relative" }}>
        {/* Selection overlay box — positioned using measured pixel coords from the DOM */}
        {hasActiveRange && overlayPos && (
          <div
            style={{
              position: "absolute",
              top: 2, bottom: 2,
              left: overlayPos.left,
              width: overlayPos.width,
              background: "rgba(69,137,255,0.12)",
              border: "2px solid rgba(69,137,255,0.85)",
              borderRadius: 4,
              boxShadow: "0 0 12px rgba(69,137,255,0.3)",
              pointerEvents: "none",
              zIndex: 5,
            }}
          />
        )}

        {/* Flex bar container — barsRef attached so useLayoutEffect can measure column positions */}
        <div
          ref={barsRef}
          key={scores.length + '|' + maxZ.toFixed(1)}
          style={{ display: "flex", alignItems: "stretch", gap: 1.5, height: 196, background: "rgba(255,255,255,0.03)", borderRadius: 6, padding: "4px 4px", cursor: isRange ? "col-resize" : "pointer", userSelect: "none" }}
          onMouseLeave={() => { if (dragStart !== null) setDragEnd(dragEnd); }}
        >
          {scores.map((z, i) => {
            const sel = selectedBucket === i;
            const flashing = flashBucket === i;
            const hasDeploy = deploymentBuckets?.[i] === true;
            const problemCount = davisProblemCounts?.[i] ?? 0;
            const inActiveRange = hasActiveRange && i >= activeMin! && i <= activeMax!;

            // Dim bars outside an active range selection
            const barOpacity = hasActiveRange
              ? (inActiveRange ? 1 : 0.2)
              : (selectedBucket === null ? 0.85 : sel ? 1 : 0.35);

            return (
              <div
                key={i}
                style={{ flex: 1, display: "flex", flexDirection: "column", borderRadius: 2 }}
                onMouseDown={(e) => { e.preventDefault(); setZoomPopup(null); setDragStart(i); setDragEnd(i); }}
                onMouseEnter={() => { if (dragStart !== null) setDragEnd(i); }}
              >
                {/* Fixed 16px marker zone — always above bars */}
                <div style={{ height: 16, flexShrink: 0, position: "relative", display: "flex", alignItems: "center", justifyContent: "center", gap: 2 }}>
                  {hasDeploy && (
                    <div
                      title="Deployment"
                      style={{ width: 5, height: 5, borderRadius: "50%", background: "#10B981", boxShadow: "0 0 5px #10B98190", flexShrink: 0 }}
                    />
                  )}
                  {problemCount > 0 && (
                    useDots ? (
                      <div
                        title={`${problemCount} problem${problemCount !== 1 ? "s" : ""} opened`}
                        style={{ width: problemDotSize(problemCount), height: problemDotSize(problemCount), borderRadius: "50%", background: "#FF073A", boxShadow: `0 0 ${problemDotSize(problemCount) - 1}px #FF073A90`, flexShrink: 0 }}
                      />
                    ) : (
                      <div
                        title={`${problemCount} problem${problemCount !== 1 ? "s" : ""} opened`}
                        style={{ fontSize: 8, fontWeight: 900, lineHeight: 1, color: "#FF073A", textShadow: "0 0 4px #FF073A", userSelect: "none", pointerEvents: "none" }}
                      >
                        {problemCount}
                      </div>
                    )
                  )}
                </div>

                {/* Bar area */}
                <div style={{ flex: 1, display: "flex", alignItems: "flex-end" }}>
                  <div
                    title={(() => {
                      const br = bucketDetails[i]?.metrics.find(m => m.bucketRange)?.bucketRange;
                      const timeRange = br ? ` · ${fmtZoomTime(parseDqlTime(br.from))} – ${fmtZoomTime(parseDqlTime(br.to))}` : "";
                      return `Bucket ${i + 1}: Z=${z.toFixed(2)}${timeRange}${hasDeploy ? " · deployment" : ""}${problemCount > 0 ? ` · ${problemCount} problem${problemCount !== 1 ? "s" : ""} opened` : ""} — click to investigate or drag to zoom`;
                    })()}
                    style={{
                      width: "100%", height: `${Math.max(8, (z / maxZ) * 100)}%`,
                      background: barColor(z), borderRadius: 2,
                      opacity: barOpacity,
                      transition: flashing ? "none" : "opacity 0.15s, box-shadow 0.2s",
                      boxShadow: sel ? `0 0 10px ${barColor(z)}80` : "none",
                      outline: sel ? `2px solid ${barColor(z)}` : "none",
                      outlineOffset: 1,
                      transformOrigin: "bottom",
                      animation: flashing ? "heatbar-grow 0.55s cubic-bezier(0.34,1.56,0.64,1)" : `hotBarGrow 0.15s ease-out ${i * 12}ms both`,
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Zoom popup — appears after drag-select of a range */}
      {zoomPopup && (() => {
        const bounds = zoomBounds(zoomPopup.startBucket, zoomPopup.endBucket);
        const dur = bounds ? bounds.to - bounds.from : 0;
        const bucketCount = zoomPopup.endBucket - zoomPopup.startBucket + 1;
        return (
          <div style={{ marginTop: 6, padding: "10px 14px", background: "rgba(10,15,30,0.97)", border: "1px solid rgba(69,137,255,0.45)", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, boxShadow: "0 4px 24px rgba(0,0,0,0.6)" }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: "rgba(255,255,255,0.85)" }}>
                {bounds ? <>{fmtZoomTime(bounds.from)} {String.fromCharCode(8212)} {fmtZoomTime(bounds.to)}
                  <span style={{ marginLeft: 8, fontSize: 11, color: "rgba(255,255,255,0.4)", fontWeight: 400 }}>({fmtDuration(dur)})</span></> : "Bucket timestamps unavailable; zoom is not available."}
              </div>
              {!bounds && <div style={{ fontSize: 11, color: "rgba(255,255,255,0.6)", marginTop: 4 }}>You can still click an individual bucket to investigate, or select a shorter timeframe for a closer view.</div>}
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>
                {bucketCount} bucket{bucketCount !== 1 ? "s" : ""} selected
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              {onZoomRange && bounds && (
                <button
                  onClick={handleZoomConfirm}
                  style={{ display: "flex", alignItems: "center", gap: 6, background: "rgba(69,137,255,0.2)", border: "1px solid rgba(69,137,255,0.6)", borderRadius: 6, color: "#7ab4ff", fontSize: 12, fontWeight: 700, padding: "5px 14px", cursor: "pointer" }}
                >
                  🔍 Zoom in
                </button>
              )}
              <button
                onClick={() => setZoomPopup(null)}
                style={{ background: "transparent", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 6, color: "rgba(255,255,255,0.4)", fontSize: 12, padding: "5px 10px", cursor: "pointer" }}
              >
                ✕
              </button>
            </div>
          </div>
        );
      })()}

      {/* Legend */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
        <span style={{ fontSize: 9, color: "rgba(255,255,255,0.2)" }}>{String.fromCharCode(8592)} start</span>
        <div style={{ display: "flex", gap: 10 }}>
          {[{ z: 0, label: "Normal", color: "#4589FF" }, { z: 0.75, label: "Elevated", color: "#FFF04D" }, { z: 1.5, label: "Warm", color: "#FF3D9A" }, { z: 2.5, label: "Spike", color: "#FF073A" }].map((l) => (
            <span key={l.z} style={{ fontSize: 9, color: l.color }}>{String.fromCharCode(9679)} {l.label}</span>
          ))}
          {hasDeployments && <span style={{ fontSize: 9, color: "#10B981" }}>{String.fromCharCode(9679)} Deployment</span>}
          {hasDavisProblems && <span style={{ fontSize: 9, color: "#FF073A", fontWeight: 700 }}>{useDots ? "● Problems opened" : "N Problems opened"}</span>}
        </div>
        <span style={{ fontSize: 9, color: "rgba(255,255,255,0.2)" }}>now {String.fromCharCode(8594)}</span>
      </div>
      {davisProblems && davisProblems.count > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6, padding: "5px 10px", background: "rgba(255,7,58,0.07)", border: "1px solid rgba(255,7,58,0.25)", borderRadius: 6 }}>
          <div style={{ width: 7, height: 7, borderRadius: "50%", background: "#FF073A", boxShadow: "0 0 6px #FF073A80", flexShrink: 0 }} />
          <span style={{ fontSize: 11, color: "#FF8080", fontWeight: 600 }}>
            {davisProblems.count} active problem{davisProblems.count !== 1 ? "s" : ""}
          </span>
          {davisProblems.titles[0] && (
            <span style={{ fontSize: 11, color: "rgba(255,255,255,0.45)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" as const }}>
              {String.fromCharCode(8212)} {davisProblems.titles[0]}{davisProblems.count > 1 ? ` +${davisProblems.count - 1} more` : ""}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Typewriter narrative ─────────────────────────────────────────────────

function TypewriterNarrative({ text }: { text: string }) {
  const [charCount, setCharCount] = useState(0);
  const lastText = useRef("");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (lastText.current !== text) {
      lastText.current = text;
      setCharCount(0);
    }
  }, [text]);

  useEffect(() => {
    if (charCount >= text.length) return;
    // Word-boundary aware: advance to end of next word for smoother feel
    const nextSpace = text.indexOf(" ", charCount + 1);
    const nextStop = nextSpace === -1 ? text.length : nextSpace + 1;
    // Slight pause after sentence-ending punctuation
    const lastChar = text[charCount - 1];
    const delay = lastChar === "." || lastChar === "!" || lastChar === "?" ? 120
      : lastChar === "," ? 55
      : 28 + Math.random() * 14;
    timerRef.current = setTimeout(() => setCharCount(nextStop), delay);
    return () => { if (timerRef.current) clearTimeout(timerRef.current); };
  }, [charCount, text]);

  const done = charCount >= text.length;
  const displayed = text.slice(0, charCount);

  return (
    <div style={{ background: "linear-gradient(135deg, rgba(69,137,255,0.07) 0%, rgba(124,58,237,0.04) 100%)", border: "1px solid rgba(69,137,255,0.2)", borderLeft: "3px solid #4589FF", borderRadius: "0 10px 10px 0", padding: "14px 18px", marginBottom: 20 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <span style={{ fontSize: 13, color: "#7ab4ff", animation: done ? "none" : "iq-ai-star 2s ease-in-out infinite" }}>{String.fromCharCode(10022)}</span>
        <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: "0.1em", textTransform: "uppercase", color: "#7ab4ff" }}>NavigatorIQ Launcher Intelligence</span>
        {!done && (
          <span style={{ display: "flex", gap: 3, alignItems: "center", marginLeft: 4 }}>
            {[0, 1, 2].map((i) => (
              <span key={i} style={{ display: "inline-block", width: 4, height: 4, borderRadius: "50%", background: "#4589FF", animation: `iq-dot 1.4s ease-in-out ${i * 0.16}s infinite` }} />
            ))}
          </span>
        )}
      </div>
      <div style={{ fontSize: 13, color: "rgba(255,255,255,0.82)", lineHeight: 1.78 }}>
        {displayed}
        {!done && <span style={{ color: "#7ab4ff", animation: "iq-blink 0.7s step-end infinite", fontWeight: 100 }}>▋</span>}
      </div>
      <style>{`
        @keyframes iq-ai-star { 0%,100%{opacity:1;transform:scale(1)} 50%{opacity:0.4;transform:scale(0.85)} }
        @keyframes iq-dot { 0%,60%,100%{transform:translateY(0)} 30%{transform:translateY(-4px)} }
        @keyframes iq-blink { 0%,100%{opacity:1} 50%{opacity:0} }
      `}</style>
    </div>
  );
}

// ─── Inline threshold editor ──────────────────────────────────────────────

function ThresholdPopover({ item, onSave, onClose }: { item: AssessmentItem; onSave: (label: string, warn: number | undefined, crit: number | undefined) => void; onClose: () => void }) {
  const [warnStr, setWarnStr] = useState("");
  const [critStr, setCritStr] = useState("");
  const suffix = item.metricUnit ?? "";

  const handleSave = (e: React.MouseEvent) => {
    e.stopPropagation();
    const warn = warnStr.trim() !== "" ? parseFloat(warnStr) : undefined;
    const crit = critStr.trim() !== "" ? parseFloat(critStr) : undefined;
    onSave(item.metricLabel!, warn, crit);
    onClose();
  };

  return (
    <div
      style={{ background: "#1a1f2e", border: "1px solid rgba(69,137,255,0.35)", borderRadius: 8, padding: "12px 14px", marginTop: 8 }}
      onClick={(e) => e.stopPropagation()}
    >
      <div style={{ fontSize: 11, fontWeight: 700, color: "rgba(69,137,255,0.9)", letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: 10 }}>
        Set Thresholds {String.fromCharCode(8212)} {item.metricLabel}
      </div>
      <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 10 }}>
        {[{ label: "Warning", value: warnStr, set: setWarnStr, accent: "#F59E0B" }, { label: "Critical", value: critStr, set: setCritStr, accent: "#EF4444" }].map(({ label, value, set, accent }) => (
          <div key={label} style={{ flex: 1 }}>
            <div style={{ fontSize: 10, color: accent, fontWeight: 700, marginBottom: 4 }}>{label}{suffix ? ` (${suffix})` : ""}</div>
            <input
              type="number"
              value={value}
              onChange={(e) => set(e.target.value)}
              placeholder={label === "Warning" ? "e.g. 1.0" : "e.g. 2.0"}
              style={{ width: "100%", background: "rgba(255,255,255,0.06)", border: `1px solid ${accent}40`, borderRadius: 5, padding: "5px 8px", color: "#fff", fontSize: 13, outline: "none", boxSizing: "border-box" }}
            />
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <button
          onClick={handleSave}
          style={{ flex: 1, background: "rgba(69,137,255,0.2)", border: "1px solid rgba(69,137,255,0.4)", borderRadius: 5, padding: "6px 0", color: "#4589FF", fontWeight: 700, fontSize: 12, cursor: "pointer" }}
        >
          Save
        </button>
        <button
          onClick={(e) => { e.stopPropagation(); onClose(); }}
          style={{ background: "transparent", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 5, padding: "6px 10px", color: "rgba(255,255,255,0.5)", fontSize: 12, cursor: "pointer" }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ─── Mini inline sparkline for assessment cards ──────────────────────────

function MiniSparkline({ data, color }: { data: number[]; color: string }) {
  if (data.length < 2) return null;
  const W = 56, H = 20;
  const min = Math.min(...data), max = Math.max(...data);
  const range = Math.max(max - min, 0.001);
  const xOf = (i: number) => (i / (data.length - 1)) * W;
  const yOf = (v: number) => H - ((v - min) / range) * (H - 2) - 1;
  const pts = data.map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(" ");
  const fillPts = `${xOf(0).toFixed(1)},${H} ${pts} ${xOf(data.length - 1).toFixed(1)},${H}`;
  return (
    <svg width={W} height={H} style={{ flexShrink: 0, overflow: "visible" }}>
      <polygon points={fillPts} fill={color} opacity={0.12} />
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.5} strokeOpacity={0.75} strokeLinejoin="round" />
      <circle cx={xOf(data.length - 1)} cy={yOf(data[data.length - 1])} r={2} fill={color} />
    </svg>
  );
}

// ─── Assessment item row ──────────────────────────────────────────────────

function AssessmentItemRow({ item, onForecast, index, onUpdateThreshold }: {
  item: AssessmentItem;
  onForecast?: (item: AssessmentItem) => void;
  index: number;
  onUpdateThreshold?: (label: string, warn: number | undefined, crit: number | undefined) => void;
}) {
  const [expanded, setExpanded] = useState(index === 0);
  const [editingThreshold, setEditingThreshold] = useState(false);
  const colors = { red: "#EF4444", yellow: "#F59E0B", green: "#10B981" };
  const color = colors[item.severity];

  const openApp = (appPath: string, tab?: string) => {
    const path = `/ui/apps/${appPath}${tab ? `?tab=${encodeURIComponent(tab)}` : ""}`;
    try { window.open(`${getEnvironmentUrl()}${path}`, "_blank", "noopener,noreferrer"); }
    catch { window.open(path, "_blank", "noopener,noreferrer"); }
  };

  return (
    <div style={{ borderRadius: 8, border: `1px solid ${color}25`, background: `${color}08`, marginBottom: 6, overflow: "hidden" }}>
      <div style={{ padding: "10px 14px", cursor: "pointer", display: "flex", alignItems: "center", gap: 10 }} onClick={() => setExpanded((v) => !v)}>
        <SeverityDot severity={item.severity} />
        <div style={{ flex: 1, fontSize: 13, fontWeight: 600, color: "#fff" }}>{item.title}</div>
        {item.sparkline && item.sparkline.length >= 2 && (
          <MiniSparkline data={item.sparkline} color={color} />
        )}
        {item.metricValue !== undefined && (
          <div style={{ fontSize: 12, color, fontWeight: 700, flexShrink: 0 }}>{item.metricValue.toFixed(1)}{item.metricUnit ?? ""}</div>
        )}
        {item.needsThreshold && item.metricLabel && onUpdateThreshold && (
          <button
            title="Set thresholds for this metric"
            onClick={(e) => { e.stopPropagation(); setEditingThreshold((v) => !v); setExpanded(true); }}
            style={{ background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 4, padding: "2px 6px", color: "#4589FF", fontSize: 12, cursor: "pointer", flexShrink: 0 }}
          >
            {String.fromCharCode(9998)}
          </button>
        )}
        {item.trend && item.trend !== "stable" && (
          <div style={{ flexShrink: 0 }}>
            {Math.abs(item.trendPct ?? 0) >= 25 && item.severity !== "green" ? (
              <div style={{ fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 4, background: item.trend === "up" ? "rgba(239,68,68,0.15)" : "rgba(16,185,129,0.15)", color: item.trend === "up" ? "#F87171" : "#34D399", border: `1px solid ${item.trend === "up" ? "rgba(239,68,68,0.35)" : "rgba(16,185,129,0.35)"}`, whiteSpace: "nowrap" as const }}>
                {item.trend === "up" ? String.fromCharCode(8593) : String.fromCharCode(8595)} {Math.abs(item.trendPct ?? 0).toFixed(0)}% vs prior
              </div>
            ) : (
              <TrendArrow trend={item.trend} pct={item.trendPct} />
            )}
          </div>
        )}
        <div style={{ color: "rgba(255,255,255,0.4)", fontSize: 14, marginLeft: 4 }}>{expanded ? String.fromCharCode(9650) : String.fromCharCode(9660)}</div>
      </div>
      {expanded && (
        <div style={{ padding: "0 14px 12px", borderTop: `1px solid ${color}20` }}>
          <p style={{ margin: "10px 0 8px", fontSize: 12.5, color: "rgba(255,255,255,0.75)", lineHeight: 1.6 }}>{item.detail}</p>
          {item.recommendation && (
            <div style={{ background: "rgba(69,137,255,0.06)", border: "1px solid rgba(69,137,255,0.15)", borderRadius: 6, padding: "8px 12px", marginBottom: 8 }}>
              <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(69,137,255,0.8)", marginBottom: 3 }}>Recommendation</div>
              <div style={{ fontSize: 12.5, color: "rgba(255,255,255,0.75)", lineHeight: 1.5 }}>{item.recommendation}</div>
            </div>
          )}
          {editingThreshold && item.metricLabel && onUpdateThreshold && (
            <ThresholdPopover
              item={item}
              onSave={(label, warn, crit) => { onUpdateThreshold(label, warn, crit); setEditingThreshold(false); }}
              onClose={() => setEditingThreshold(false)}
            />
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
            {onForecast && item.metricLabel && item.sparkline && item.sparkline.length >= 2 && <AppButton label="Forecast" onClick={() => onForecast(item)} color="#4589FF" />}
            {item.builtinAppPath && <AppButton label={item.builtinAppLabel ?? "Open App"} onClick={() => openApp(item.builtinAppPath!)} color="#4589FF" />}
            {item.customApp && <AppButton label={item.customApp.tab ? `${item.customApp.label} → ${item.customApp.tab}` : item.customApp.label} onClick={() => openApp(item.customApp!.appPath, item.customApp!.tab)} color="#7C3AED" />}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Severity section ─────────────────────────────────────────────────────

function SeveritySection({ severity, items, label, defaultOpen, onForecast, onUpdateThreshold }: { severity: "red" | "yellow" | "green" | "recovering"; items: AssessmentItem[]; label: string; defaultOpen: boolean; onForecast?: (item: AssessmentItem) => void; onUpdateThreshold?: (label: string, warn: number | undefined, crit: number | undefined) => void }) {
  const [open, setOpen] = useState(defaultOpen);
  if (items.length === 0) return null;
  const colors = { red: "#EF4444", yellow: "#F59E0B", green: "#10B981", recovering: "#F97316" };
  const icons = { red: "🔴", yellow: "🟡", green: "🟢", recovering: "🔄" };
  const color = colors[severity] ?? "#F97316";
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", padding: "8px 0", marginBottom: open ? 10 : 0 }} onClick={() => setOpen((v) => !v)}>
        <span style={{ fontSize: 16 }}>{icons[severity]}</span>
        <div style={{ flex: 1 }}>
          <span style={{ fontSize: 14, fontWeight: 700, color }}>{label}</span>
          <span style={{ fontSize: 12, color: "rgba(255,255,255,0.4)", marginLeft: 8 }}>({items.length} item{items.length !== 1 ? "s" : ""})</span>
        </div>
        <div style={{ color: "rgba(255,255,255,0.35)", fontSize: 13 }}>{open ? String.fromCharCode(9650) : String.fromCharCode(9660)}</div>
      </div>
      {open && items.map((item, i) => <AssessmentItemRow key={i} item={item} onForecast={onForecast} index={i} onUpdateThreshold={onUpdateThreshold} />)}
    </div>
  );
}

// ─── Health sparkline ─────────────────────────────────────────────────────

function HealthSparkline({ readings, currentScore, health, heatScores, onPeakClick, onBestClick }: {
  readings: HealthReading[]; currentScore: number; health: "red" | "yellow" | "green"; heatScores?: number[];
  onPeakClick?: (idx: number) => void; onBestClick?: (idx: number) => void;
}) {
  const useHeat = heatScores && heatScores.length >= 2;
  const plotData = useHeat ? heatScores : [...readings.map((r) => r.score), currentScore];
  if (plotData.length < 2) return null;
  const W = 280, H = 28;
  const minV = Math.max(0, Math.min(...plotData));
  const maxV = Math.max(...plotData);
  const range = Math.max(maxV - minV, useHeat ? 0.1 : 10);
  const xOf = (i: number) => (i / (plotData.length - 1)) * W;
  const yOf = (v: number) => H - ((v - minV) / range) * H;
  const pts = plotData.map((v, i) => `${xOf(i)},${yOf(v)}`).join(" ");
  const lastV = plotData[plotData.length - 1];
  const trend = plotData.length >= 2 ? plotData[plotData.length - 1] - plotData[plotData.length - 2] : 0;
  const color = health === "green" ? "#10B981" : health === "yellow" ? "#F59E0B" : "#EF4444";

  // Peak and best indices via reduce (avoids indexOf float-equality issues)
  const peakIdx = useHeat ? heatScores.reduce((pi, v, i) => v > heatScores[pi] ? i : pi, 0) : -1;
  const bestIdx = useHeat ? heatScores.reduce((bi, v, i) => v < heatScores[bi] ? i : bi, 0) : -1;
  const peakZ   = useHeat ? heatScores[peakIdx] : 0;
  const bestZ   = useHeat ? heatScores[bestIdx] : 0;

  const heatColor  = peakZ >= 2.5 ? "#FF073A" : peakZ >= 1.5 ? "#FF3D9A" : peakZ >= 0.75 ? "#FFF04D" : "#4589FF";
  const heatLabel  = peakZ >= 2.5 ? "SPIKE" : peakZ >= 1.5 ? "HOT" : peakZ >= 0.75 ? "WARM" : "COOL";
  const bestColor  = "#10B981";
  const bestLabel  = bestZ <= 0.05 ? "QUIET" : bestZ <= 0.75 ? "CALM" : "NORMAL";

  const [peakHover, setPeakHover] = useState(false);
  const [bestHover, setBestHover] = useState(false);

  const pillBase = (col: string, hover: boolean): React.CSSProperties => ({
    textAlign: "center", padding: "5px 11px", borderRadius: 9, flexShrink: 0,
    background: hover ? `${col}2e` : `${col}1a`,
    border: `1px solid ${col}${hover ? "99" : "66"}`,
    boxShadow: `0 0 ${hover ? "20px" : "14px"} ${col}${hover ? "66" : "44"}, inset 0 0 6px ${col}11`,
    cursor: onPeakClick ? "pointer" : "default",
    transition: "all 0.15s",
    userSelect: "none" as const,
  });

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, flexShrink: 0 }}>

      {/* Pills — best (green) first, peak (red) second */}
      {useHeat && (
        <div style={{ display: "flex", flexDirection: "row", gap: 5, flexShrink: 0 }}>
          {/* Best pill */}
          <div
            style={pillBase(bestColor, bestHover)}
            onMouseEnter={() => setBestHover(true)}
            onMouseLeave={() => setBestHover(false)}
            onClick={() => bestIdx >= 0 && onBestClick?.(bestIdx)}
            title={"Quietest bucket in this window " + String.fromCharCode(8212) + " click to focus"}
          >
            <div style={{ fontSize: 17, fontWeight: 900, color: bestColor, lineHeight: 1, letterSpacing: -0.5 }}>
              {bestZ.toFixed(1)}{String.fromCharCode(963)}
            </div>
            <div style={{ fontSize: 8, fontWeight: 800, color: bestColor, opacity: 0.85, letterSpacing: "0.12em", marginTop: 2 }}>
              {bestLabel}
            </div>
          </div>
          {/* Peak pill */}
          <div
            style={pillBase(heatColor, peakHover)}
            onMouseEnter={() => setPeakHover(true)}
            onMouseLeave={() => setPeakHover(false)}
            onClick={() => peakIdx >= 0 && onPeakClick?.(peakIdx)}
            title={"Peak hotness in this window " + String.fromCharCode(8212) + " click to focus that bucket"}
          >
            <div style={{ fontSize: 17, fontWeight: 900, color: heatColor, lineHeight: 1, letterSpacing: -0.5 }}>
              {peakZ.toFixed(1)}{String.fromCharCode(963)}
            </div>
            <div style={{ fontSize: 8, fontWeight: 800, color: heatColor, opacity: 0.85, letterSpacing: "0.12em", marginTop: 2 }}>
              {heatLabel}
            </div>
          </div>
        </div>
      )}

      {/* Sparkline + legend */}
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <svg width={W} height={H} style={{ overflow: "visible" }}>
          <polyline points={pts} fill="none" stroke={color} strokeWidth={1.5} strokeOpacity={0.7} strokeLinejoin="round" />
          <circle cx={xOf(plotData.length - 1)} cy={yOf(lastV)} r={2.5} fill={color} />
        </svg>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: W }}>
          <span style={{ fontSize: 9, color: "rgba(255,255,255,0.25)" }}>{String.fromCharCode(8592)} start</span>
          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <svg width={18} height={7} style={{ flexShrink: 0 }}>
              <line x1={0} y1={3.5} x2={18} y2={3.5} stroke={color} strokeWidth={1.5} strokeOpacity={0.7} />
            </svg>
            <span style={{ fontSize: 9, color: "rgba(255,255,255,0.32)" }}>activity heat {String.fromCharCode(183)} {plotData.length} intervals</span>
          </div>
          <span style={{ fontSize: 9, color: "rgba(255,255,255,0.25)" }}>now {String.fromCharCode(8594)}</span>
        </div>
      </div>

      {/* Health score */}
      <div style={{ textAlign: "right", flexShrink: 0 }}>
        <div style={{ fontSize: 18, fontWeight: 800, color, lineHeight: 1 }}>{currentScore}</div>
        <div style={{ fontSize: 9, color: "rgba(255,255,255,0.4)", marginTop: 1 }}>
          Health {trend > 0 ? String.fromCharCode(8593) : trend < 0 ? String.fromCharCode(8595) : String.fromCharCode(8594)}
        </div>
      </div>
    </div>
  );
}

// ─── Health badge ─────────────────────────────────────────────────────────

function HealthBadge({ health }: { health: "red" | "yellow" | "green" }) {
  const map = {
    red: { label: "Critical", color: "#EF4444", bg: "rgba(239,68,68,0.1)", border: "rgba(239,68,68,0.3)" },
    yellow: { label: "Warning", color: "#F59E0B", bg: "rgba(245,158,11,0.1)", border: "rgba(245,158,11,0.3)" },
    green: { label: "Healthy", color: "#10B981", bg: "rgba(16,185,129,0.1)", border: "rgba(16,185,129,0.3)" },
  };
  const m = map[health];
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 6, background: m.bg, border: `1px solid ${m.border}`, borderRadius: 20, padding: "4px 12px" }}>
      <div style={{ width: 8, height: 8, borderRadius: "50%", background: m.color, boxShadow: `0 0 8px ${m.color}` }} />
      <span style={{ fontSize: 13, fontWeight: 700, color: m.color }}>{m.label}</span>
    </div>
  );
}

// ─── Deployment analysis ──────────────────────────────────────────────────

interface DeploymentAnalysis {
  totalDeployments: number;
  deploymentEvents: Array<{
    index: number;
    beforeScore: number | null;
    afterScore: number | null;
    impact: "improved" | "degraded" | "neutral" | "unavailable";
  }>;
  positiveImpact: number;
  negativeImpact: number;
  overallTrend: string;
}

function analyzeDeploymentImpact(deploymentBuckets: boolean[], heatScores: number[]): DeploymentAnalysis {
  const events: DeploymentAnalysis["deploymentEvents"] = [];
  let positive = 0, negative = 0;
  const aligned = deploymentBuckets.length === heatScores.length + 1 && heatScores.length > 0;

  for (let i = 0; i < deploymentBuckets.length; i++) {
    if (!deploymentBuckets[i]) continue;

    const before = aligned && i > 0 ? heatScores[i - 1] : undefined;
    const after = aligned ? heatScores[i + 1] : undefined;
    const beforeScore = typeof before === "number" && Number.isFinite(before) ? before : null;
    const afterScore = typeof after === "number" && Number.isFinite(after) ? after : null;

    let impact: DeploymentAnalysis["deploymentEvents"][number]["impact"] = "unavailable";
    if (beforeScore !== null && afterScore !== null) {
      impact = "neutral";
      if (afterScore < beforeScore) {
        impact = "improved";
        positive++;
      } else if (afterScore > beforeScore) {
        impact = "degraded";
        negative++;
      }
    }

    events.push({ index: i, beforeScore, afterScore, impact });
  }

  const totalDeployments = deploymentBuckets.filter((d) => d).length;
  const overallTrend = positive > negative ? "More deployment buckets were followed by lower heat" : negative > positive ? "More deployment buckets were followed by higher heat" : "Deployment buckets show mixed or unavailable heat changes";

  return { totalDeployments, deploymentEvents: events, positiveImpact: positive, negativeImpact: negative, overallTrend };
}

function AssessmentBucketRow({ title, status, tone, before, current, after, available, onSelect, onOpenProblems, primaryDriver }: {
  title: string; status: string; tone: "red" | "green" | "neutral"; before: number | null; current: number | null; after: number | null;
  available: boolean; onSelect: () => void; onOpenProblems?: () => void; primaryDriver?: { label: string; zScore: number };
}) {
  const colors = {
    red: { background: "#782335", border: "#FF667A", badge: "#FFCAD1" },
    green: { background: "#07543E", border: "#38D99B", badge: "#B7F9D8" },
    neutral: { background: "#31374A", border: "#8995AD", badge: "#E0E7F5" },
  }[tone];
  const score = (value: number | null) => value === null ? "N/A" : `Z=${value.toFixed(2)}`;
  const delta = before === null || after === null ? null : after - before;
  // When onOpenProblems is provided (problem rows), never disable — the inner span handles its own click
  const isDisabled = onOpenProblems ? false : !available;
  return (
    <button type="button" disabled={isDisabled} onClick={available ? onSelect : undefined}
      title={onOpenProblems ? (available ? "Launch Why Is This Hot for this bucket" : "Why Is This Hot is unavailable for this bucket") : (available ? "Open this bucket in Bucket Diagnosis" : "Bucket Diagnosis is unavailable because the bucket is incomplete, missing, or timelines differ")}
      style={{ width: "100%", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px 24px", padding: "14px 18px", background: colors.background, borderRadius: 8, marginBottom: 8, border: `1px solid ${colors.border}`, borderLeft: `5px solid ${colors.border}`, color: "#fff", textAlign: "left", cursor: available ? "pointer" : "default" }}>
      <span style={{ flex: "1 1 235px", minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 15, fontWeight: 700 }}>{title}</span>
        {primaryDriver && (
          <span style={{ display: "block", fontSize: 11, fontWeight: 600, marginTop: 3, color: colors.badge, opacity: 0.85 }}>
            Primary driver: {primaryDriver.label} (+{primaryDriver.zScore.toFixed(1)}{String.fromCharCode(963)})
          </span>
        )}
      </span>
      <span style={{ display: "flex", flexWrap: "wrap", gap: "6px 18px", fontSize: 13, color: "#F2F5FA" }}>
        <span>Before <strong>{score(before)}</strong></span>
        <span>Bucket <strong>{score(current)}</strong></span>
        <span>After <strong>{score(after)}</strong></span>
        <span>Change <strong>{delta === null ? "N/A" : `${delta > 0 ? "+" : ""}${delta.toFixed(2)} Z`}</strong></span>
      </span>
      <span style={{ flexShrink: 0, color: colors.badge, fontSize: 14, fontWeight: 800 }}>{status}</span>
      {onOpenProblems ? (
        <span
          onClick={(e) => { e.stopPropagation(); onOpenProblems(); }}
          title="Launch problems for this bucket's timeframe"
          style={{ flexShrink: 0, fontSize: 12, fontWeight: 600, color: "#a9ceff", cursor: "pointer" }}
        >Open problems →</span>
      ) : (
        <span style={{ flexShrink: 0, fontSize: 12, fontWeight: 600, color: "#fff" }}>{available ? "Open bucket →" : "Bucket unavailable"}</span>
      )}
    </button>
  );
}

function DeploymentAssessment({ deploymentBuckets, heatScores, bucketLabel, bucketDetails, onSelectBucket }: { deploymentBuckets: boolean[]; heatScores: number[]; bucketLabel: string; bucketDetails: HeatBucketDetail[]; onSelectBucket: (index: number) => void }) {
  const [open, setOpen] = useState(false);
  const analysis = useMemo(() => analyzeDeploymentImpact(deploymentBuckets, heatScores), [deploymentBuckets, heatScores]);
  const deploymentId = useId();

  if (analysis.totalDeployments === 0) return null;

  return (
    <div style={{ marginBottom: 20 }}>
      <SectionHeader
        title="Deployment Assessment"
        description={`${analysis.totalDeployments} ${bucketLabel} deployment bucket(s) detected. Comparing activity heat before and after.`}
        expanded={open}
        controls={deploymentId}
        onToggle={() => setOpen((v) => !v)}
        summary={
          <span style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            {[
              { v: analysis.positiveImpact, label: "Lower", color: "#10B981" },
              { v: analysis.negativeImpact, label: "Higher", color: "#EF4444" },
            ].map((s) => (
              <span key={s.label} style={{ fontSize: 12, fontWeight: 600, color: s.color, whiteSpace: "nowrap" }}>
                {s.v} {s.label}
              </span>
            ))}
          </span>
        }
      />

      {open && (
        <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 8, padding: 16, marginBottom: 20 }} id={deploymentId}>
          {/* Overall trend */}
          <div style={{ marginBottom: 16, padding: 12, background: "rgba(255,255,255,0.05)", borderRadius: 6, borderLeft: `3px solid ${analysis.positiveImpact > analysis.negativeImpact ? "#10B981" : analysis.negativeImpact > analysis.positiveImpact ? "#EF4444" : "#F59E0B"}` }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: "rgba(255,255,255,0.7)" }}>Observation</div>
            <div style={{ fontSize: 13, color: "#fff", marginTop: 4, fontWeight: 600 }}>{analysis.overallTrend}</div>
            {analysis.totalDeployments > 0 && (
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", marginTop: 6 }}>
                {analysis.positiveImpact} of {analysis.totalDeployments} deployment buckets had lower heat after than before. Heat changes are associations, not proof of deployment impact or health improvement.
              </div>
            )}
          </div>

          {/* Deployment events */}
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.3)", marginBottom: 10 }}>Deployment Events</div>
            {analysis.deploymentEvents.map((evt, i) => {
              const impactLabel = evt.impact === "improved" ? "Lower heat" : evt.impact === "degraded" ? "Higher heat" : evt.impact === "neutral" ? "Unchanged" : "Comparison unavailable";
              const available = deploymentBuckets.length === heatScores.length + 1 && bucketDetails[evt.index]?.bucketIndex === evt.index;
              const detail = bucketDetails[evt.index];
              const primaryDriver = evt.impact === "degraded" && detail
                ? detail.metrics.filter((m) => !m.isTraffic && m.zScore > 0).sort((a, b) => b.zScore - a.zScore)[0]
                : undefined;
              return (
                <AssessmentBucketRow key={evt.index} title={`Deployment #${i + 1} · Bucket ${evt.index + 1}`} status={impactLabel}
                  tone={evt.impact === "improved" ? "green" : evt.impact === "degraded" ? "red" : "neutral"}
                  before={evt.beforeScore} current={deploymentBuckets.length === heatScores.length + 1 && Number.isFinite(heatScores[evt.index]) ? heatScores[evt.index] : null} after={evt.afterScore}
                  available={available} onSelect={() => onSelectBucket(evt.index)}
                  primaryDriver={primaryDriver ? { label: primaryDriver.label, zScore: primaryDriver.zScore } : undefined} />
              );
            })}
          </div>

          {/* Recommendations */}
          <div style={{ padding: 12, background: "rgba(69,137,255,0.1)", borderRadius: 6, border: "1px solid rgba(69,137,255,0.3)" }}>
            <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#a9ceff", marginBottom: 8 }}>💡 Recommendations</div>
            <ul style={{ margin: 0, paddingLeft: 16, fontSize: 12, color: "rgba(255,255,255,0.7)", lineHeight: 1.5 }}>
              {analysis.negativeImpact > analysis.positiveImpact ? (
                <>
                  <li>Review deployments in buckets associated with higher heat and check their timing and affected entities.</li>
                  <li>Consider running diagnostic analysis on the deployed services and infrastructure changes.</li>
                  <li>Evaluate deployment frequency and batch size to reduce blast radius.</li>
                </>
              ) : analysis.positiveImpact > 0 ? (
                <>
                  <li>Review the lower-heat buckets alongside their deployment details and monitor for consistency.</li>
                </>
              ) : (
                <>
                  <li>Heat comparisons may be unchanged or unavailable. Monitor for delayed effects.</li>
                  <li>Ensure adequate soak time before measuring full impact.</li>
                </>
              )}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

function ProblemAssessment({ counts, heatScores, bucketLabel, bucketDetails, onSelectBucket, from, bucketMs }: { counts: number[]; heatScores: number[]; bucketLabel: string; bucketDetails: HeatBucketDetail[]; onSelectBucket: (index: number) => void; from: string; bucketMs: number }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const events = useMemo(() => analyzeProblemBuckets(counts, heatScores), [counts, heatScores]);
  if (!events.length) return null;

  const higher = events.filter((event) => event.change === "higher").length;
  const lower = events.filter((event) => event.change === "lower").length;
  const unchanged = events.filter((event) => event.change === "unchanged").length;
  const unavailable = events.length - higher - lower - unchanged;
  const total = events.reduce((sum, event) => sum + event.count, 0);
  const labels = {
    higher: { text: "Higher heat", tone: "red" as const },
    lower: { text: "Lower heat", tone: "green" as const },
    unchanged: { text: "Unchanged", tone: "neutral" as const },
    unavailable: { text: "Comparison unavailable", tone: "neutral" as const },
  };

  return (
    <div style={{ marginBottom: 20 }}>
      <SectionHeader
        title="Problem Assessment"
        description={`${total} problem openings across ${events.length} ${bucketLabel} bucket${events.length === 1 ? "" : "s"}; heat changes counted by bucket.`}
        expanded={open}
        controls={id}
        onToggle={() => setOpen((v) => !v)}
        summary={<span style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
          {[{ count: higher, label: "Higher", color: "#EF4444" }, { count: lower, label: "Lower", color: "#10B981" }, { count: unchanged, label: "Unchanged", color: "#aaa" }, { count: unavailable, label: "Unavailable", color: "#aaa" }].map((item) => (
            <span key={item.label} style={{ fontSize: 12, fontWeight: 600, color: item.color, whiteSpace: "nowrap" }}>{item.count} {item.label}</span>
          ))}
        </span>}
      />
      {open && (
        <div id={id} style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 8, padding: 16, marginBottom: 20 }}>
          <div style={{ marginBottom: 16, padding: 12, background: "rgba(255,255,255,0.05)", borderRadius: 6, borderLeft: "3px solid #4589FF", fontSize: 12, color: "rgba(255,255,255,0.7)", lineHeight: 1.5 }}>
            <strong style={{ color: "#fff" }}>Observation</strong>
            <div>Heat is compared in the buckets immediately before and after each problem-opening bucket. Summary counts are buckets, not individual problems. Higher heat means a higher activity Z-score, not necessarily worse health.</div>
            <div>These are timeframe-wide associations, not proof that a problem caused a heat change. Comparisons assume the problem and heat timelines align; equal lengths alone do not guarantee this. Missing neighboring heat scores or differing timeline lengths make a comparison unavailable.</div>
            <div style={{ marginTop: 6, color: "rgba(255,255,255,0.55)" }}>Click anywhere on a bucket row to launch Why Is This Hot for that bucket. Use the <strong style={{ color: "#a9ceff" }}>Open problems →</strong> link to open the Dynatrace Problems app filtered to that bucket&apos;s timeframe.</div>
          </div>
          <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.3)", marginBottom: 10 }}>Problem-opening buckets</div>
          {events.map((event) => {
            const label = labels[event.change];
            const available = counts.length === heatScores.length + 1 && bucketDetails[event.index]?.bucketIndex === event.index;
            const detail = bucketDetails[event.index];
            const primaryDriver = event.change === "higher" && detail
              ? detail.metrics.filter((m) => !m.isTraffic && m.zScore > 0).sort((a, b) => b.zScore - a.zScore)[0]
              : undefined;
            const openProblems = () => {
              try {
                const fromMs = resolveDqlTimeframeEnd(from);
                const bucketStart = fromMs + event.index * bucketMs;
                const bucketEnd = fromMs + (event.index + 1) * bucketMs;
                const url = `${getEnvironmentUrl()}/ui/apps/dynatrace.davis.problems/?from=${new Date(bucketStart).toISOString()}&to=${new Date(bucketEnd).toISOString()}`;
                window.open(url, "_blank", "noopener,noreferrer");
              } catch { window.open(`${getEnvironmentUrl()}/ui/apps/dynatrace.davis.problems/`, "_blank", "noopener,noreferrer"); }
            };
            return (
              <AssessmentBucketRow key={event.index} title={`Bucket ${event.index + 1} · ${event.count} problem${event.count === 1 ? "" : "s"} opened`}
                status={label.text} tone={label.tone} before={event.beforeScore}
                current={counts.length === heatScores.length + 1 && Number.isFinite(heatScores[event.index]) ? heatScores[event.index] : null} after={event.afterScore}
                available={available} onSelect={() => onSelectBucket(event.index)}
                onOpenProblems={openProblems}
                primaryDriver={primaryDriver ? { label: primaryDriver.label, zScore: primaryDriver.zScore } : undefined} />
            );
          })}
          <div style={{ padding: 12, background: "rgba(69,137,255,0.1)", borderRadius: 6, border: "1px solid rgba(69,137,255,0.3)", fontSize: 12, color: "rgba(255,255,255,0.7)", lineHeight: 1.5 }}>
            <strong style={{ color: "#a9ceff" }}>Recommended next step</strong>
            <div>Investigate problem-opening buckets alongside their heat drivers and review the corresponding problems in Dynatrace. Check affected entities and timing before drawing conclusions.</div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Main panel ───────────────────────────────────────────────────────────

function SectionHeader({ title, description, expanded, controls, onToggle, summary }: {
  title: string; description: string; expanded: boolean; controls: string;
  onToggle: () => void; summary?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
      style={{ width: "100%", display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, textAlign: "left", background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.35)", borderRadius: 8, padding: "12px 16px", color: "#e8eeff", cursor: "pointer", marginBottom: 12 }}
    >
      <span style={{ flex: "1 1 260px", minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 15, fontWeight: 700 }}>{title}</span>
        <span style={{ display: "block", marginTop: 3, fontSize: 12, fontWeight: 400, color: "rgba(232,238,255,0.7)" }}>{description}</span>
      </span>
      {summary}
      <span aria-hidden="true" style={{ fontSize: 16, color: "#a9ceff" }}>{expanded ? "▴" : "▾"}</span>
    </button>
  );
}

export function AssessmentPanel({ assessment, isLoading, isPartial, onForecast, bucketMs = 60000, persona, personaLabel = "NavigatorIQ", heatMetrics, deploymentBuckets, davisProblemCounts, davisProblems, onUpdateThreshold, healthReadings, getHotnessHistory, from = "now()-2h", to = "now()", onZoomRange, deepDiveRiskZ = 1.5, deepDiveLookback = 3, deepDiveAnalysisDays, disableHistoricalTools = false, ftrPills, stripPills, globalHotspotPending = false, onGlobalHotspotHandled, onGhsClose, appName = "" }: AssessmentPanelProps) {
  const watchpointContext = useWatchpoints();
  const [selectedBucket, setSelectedBucket] = useState<number | null>(null);
  const [diagOpen, setDiagOpen] = useState(false);
  const [assistOpen, setAssistOpen] = useState(false);
  const [deepDiveOpen, setDeepDiveOpen] = useState(false);
  const [priorityCandidate, setPriorityCandidate] = useState<DeepDiveCandidate | null>(null);
  const [forecastOpen, setForecastOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [flashBucket, setFlashBucket] = useState<number | null>(null);
  const [focusRed, setFocusRed] = useState(false);
  const [hotspotBucketIdx, setHotspotBucketIdx] = useState(0);
  const [hotspotExplore, setHotspotExplore] = useState<
    | { kind: "metric"; key: string; label: string; bucketRange?: HeatBucketDetail["metrics"][number]["bucketRange"]; dimensionConfig?: { dimensions: string; label?: string }; drilldownLinkTemplate?: string }
    | { kind: "dql"; query: string; metric: HeatMetricConfig; bucketRange?: HeatBucketDetail["metrics"][number]["bucketRange"] }
    | { kind: "conversion"; metric: HeatMetricConfig; bucketRange?: HeatBucketDetail["metrics"][number]["bucketRange"] }
    | null
  >(null);
  const [quietBucketIdx, setQuietBucketIdx] = useState(0);
  const [quietExplore, setQuietExplore] = useState<
    | { kind: "metric"; key: string; label: string; bucketRange?: HeatBucketDetail["metrics"][number]["bucketRange"]; dimensionConfig?: { dimensions: string; label?: string }; drilldownLinkTemplate?: string }
    | { kind: "dql"; query: string; metric: HeatMetricConfig; bucketRange?: HeatBucketDetail["metrics"][number]["bucketRange"] }
    | { kind: "conversion"; metric: HeatMetricConfig; bucketRange?: HeatBucketDetail["metrics"][number]["bucketRange"] }
    | null
  >(null);
  const [worstBucketOpen, setWorstBucketOpen] = useState(false);
  const [briefingOpen, setBriefingOpen] = useState(false);
  const [patternOpen, setPatternOpen] = useState(false);
  const [whatNowOpen, setWhatNowOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffCopied, setHandoffCopied] = useState(false);
  const [activityOpen, setActivityOpen] = useState(true);
  const [timeframeOpen, setTimeframeOpen] = useState(false);
  const sectionId = useId();
  const activityId = `${sectionId}-activity`;
  const timeframeId = `${sectionId}-timeframe`;
  const watchpointsId = `${sectionId}-watchpoints`;
  const [watchpointsOpen, setWatchpointsOpen] = useState(false);
  const deepDiveCandidates = useMemo(() => selectDeepDiveCandidates(assessment.bucketDetails, heatMetrics ?? [], deepDiveRiskZ), [assessment.bucketDetails, heatMetrics, deepDiveRiskZ]);
  const historyKey = investigationKey(watchpointContext?.persona ?? "", from, to, bucketMs, deepDiveRiskZ, deepDiveLookback, heatMetrics ?? []);
  const historicalEvidence = watchpointContext?.investigation?.key === historyKey ? watchpointContext.investigation.history : undefined;
  const priorities = useMemo(() => rankInvestigations(assessment, deepDiveRiskZ, historicalEvidence).slice(0, 5), [assessment, deepDiveRiskZ, historicalEvidence]);
  const computedDeepDiveAnalysisDays = useMemo(() => calculateDeepDiveAnalysisDays(from ?? "now()-2h", to ?? "now()"), [from, to]);

  const diagDrag = useDrag({ x: 30, y: 120 });
  const assistDrag = useDrag({ x: 50, y: 90 });
  const forecastDrag = useDrag({ x: 20, y: 160 });
  const calendarDrag = useDrag({ x: 60, y: 200 });
  const briefingDrag = useDrag({ x: 40, y: 100 });
  const worstBucketDrag = useDrag({ x: 40, y: 100 });
  const whatNowDrag = useDrag({ x: 60, y: 120 });
  const handoffDrag = useDrag({ x: 60, y: 140 });

  const handleSelectBucket = useCallback((i: number | null) => {
    if (i === null) {
      setSelectedBucket(null);
      setDiagOpen(false);
    } else {
      setSelectedBucket(i);
      setDiagOpen(true);
    }
  }, []);

  const handlePillClick = useCallback((idx: number) => {
    setSelectedBucket(idx);
    setDiagOpen(true);
    setFlashBucket(idx);
    setTimeout(() => setFlashBucket(null), 700);
  }, []);

  const getRequeryData = useCallback(async (days: number): Promise<number[]> => {
    if (getHotnessHistory) return getHotnessHistory(days);
    return assessment.heatScores;
  }, [assessment.heatScores, getHotnessHistory]);

  const handleHotspot = useCallback((): boolean => {
    const scores = assessment.heatScores;
    if (!scores.length) return false;
    // Try buckets in descending heat order so sparse/empty details are skipped
    const sortedIdxs = scores
      .map((s, i) => [s, i] as [number, number])
      .sort(([a], [b]) => b - a)
      .map(([, i]) => i);
    const intervalMinutes = Math.round(bucketMs / 60000);
    for (const hotIdx of sortedIdxs) {
      const detail = assessment.bucketDetails[hotIdx];
      if (!detail) continue;
      const topM = [...detail.metrics.filter(m => !m.isTraffic)].sort((a, b) => b.zScore - a.zScore)[0];
      if (!topM) continue;
      const metric = heatMetrics?.find(hm => hm.label === topM.label);
      // Try DQL first — works even when topM.metricKey is undefined (DQL metrics in bucket detail)
      if (metric && (metric.type === "dql" || metric.dqlQuery?.trim())) {
        const q = buildDqlDrilldownQuery(metric, from, to, `${intervalMinutes}m`);
        if (q) {
          setSelectedBucket(hotIdx); setHotspotBucketIdx(hotIdx);
          setHotspotExplore({ kind: "dql", query: q, metric, bucketRange: topM.bucketRange }); return true;
        }
      }
      // Try conversion
      if (metric && buildConversionDrilldownQuery(metric, metric.dimensionConfig?.dimensions?.trim() || "dimension", from, to, `${intervalMinutes}m`)) {
        setSelectedBucket(hotIdx); setHotspotBucketIdx(hotIdx);
        setHotspotExplore({ kind: "conversion", metric, bucketRange: topM.bucketRange }); return true;
      }
      // Metric kind — requires metricKey; skip bucket if missing rather than blocking
      if (!topM.metricKey) continue;
      const key = metric?.metricKey === "dt.service.request.failure_count" && metric.type === "ratio" && metric.denominatorKey === "dt.service.request.count"
        ? "dt.service.request.failure_rate"
        : topM.metricKey === "dt.service.response.time" ? "dt.service.request.response_time" : topM.metricKey;
      setSelectedBucket(hotIdx); setHotspotBucketIdx(hotIdx);
      setHotspotExplore({ kind: "metric", key, label: topM.label, bucketRange: topM.bucketRange, dimensionConfig: metric?.dimensionConfig, drilldownLinkTemplate: metric?.drilldownLinkTemplate });
      return true;
    }
    return false;
  }, [assessment.heatScores, assessment.bucketDetails, heatMetrics, bucketMs, from, to]);

  // Count non-traffic metrics in the hottest bucket so the effect below can track when they arrive.
  // Using full array objects (not just lengths) as deps so this recalculates when metric content loads
  // even if array lengths haven't changed — which is the common partial-load pattern.
  const ghsHotMetricCount = useMemo(() => {
    if (!globalHotspotPending) return 0;
    const scores = assessment.heatScores;
    const details = assessment.bucketDetails;
    if (!scores.length) return 0;
    // Iterate in descending heat order — same as handleHotspot — so sparse entries don't block
    for (const [, i] of [...scores.map((s, i) => [s, i] as [number, number])].sort(([a], [b]) => b - a)) {
      const count = details[i]?.metrics.filter(m => !m.isTraffic).length ?? 0;
      if (count > 0) return count;
    }
    return 0;
  }, [globalHotspotPending, assessment.heatScores, assessment.bucketDetails]);

  // Auto-trigger hotspot when Global HotSpot switches to this persona.
  // handleHotspot intentionally omitted from deps — adding it causes the effect to re-fire on every
  // partial data load. ghsHotMetricCount is the key guard: the effect waits until the hot bucket's
  // non-traffic metrics are present before attempting. onGhsClose is NOT called on false here —
  // that would revert the persona prematurely when data arrives in two phases (scores first, then
  // per-metric breakdown). onGhsClose is only called by the explicit FTR close handlers below.
  useEffect(() => {
    const scores = assessment.heatScores;
    if (globalHotspotPending && scores.length > 0 && !isLoading && ghsHotMetricCount > 0) {
      const opened = handleHotspot();
      // Always clear the pending flag so stale globalHotspotPending=true doesn't fire on the
      // next persona switch. If FTR didn't open, also revert persona via onGhsClose.
      onGlobalHotspotHandled?.();
      if (!opened) onGhsClose?.();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [globalHotspotPending, assessment.heatScores.length, assessment.bucketDetails.length, isLoading, ghsHotMetricCount]);

  const handleQuietNow = useCallback(() => {
    const scores = assessment.heatScores;
    if (!scores.length) return;
    const quietIdx = scores.reduce((pi, v, i, arr) => v < arr[pi] ? i : pi, 0);
    const detail = assessment.bucketDetails[quietIdx];
    if (!detail) return;
    const nonTraffic = detail.metrics.filter(m => !m.isTraffic);
    if (!nonTraffic.length) return;
    const topM = [...nonTraffic].sort((a, b) => a.zScore - b.zScore)[0];
    if (!topM?.metricKey) return;
    setQuietBucketIdx(quietIdx);
    const metric = heatMetrics?.find(hm => hm.label === topM.label);
    const intervalMinutes = Math.round(bucketMs / 60000);
    if (metric && (metric.type === "dql" || metric.dqlQuery?.trim())) {
      const q = buildDqlDrilldownQuery(metric, from, to, `${intervalMinutes}m`);
      if (q) { setQuietExplore({ kind: "dql", query: q, metric, bucketRange: topM.bucketRange }); return; }
    }
    if (metric && buildConversionDrilldownQuery(metric, metric.dimensionConfig?.dimensions?.trim() || "dimension", from, to, `${intervalMinutes}m`)) {
      setQuietExplore({ kind: "conversion", metric, bucketRange: topM.bucketRange }); return;
    }
    const key = metric?.metricKey === "dt.service.request.failure_count" && metric.type === "ratio" && metric.denominatorKey === "dt.service.request.count"
      ? "dt.service.request.failure_rate"
      : topM.metricKey === "dt.service.response.time" ? "dt.service.request.response_time" : topM.metricKey;
    setQuietExplore({ kind: "metric", key, label: topM.label, bucketRange: topM.bucketRange, dimensionConfig: metric?.dimensionConfig, drilldownLinkTemplate: metric?.drilldownLinkTemplate });
  }, [assessment.heatScores, assessment.bucketDetails, heatMetrics, bucketMs, from, to]);

  // ─── What Now suggestions ─────────────────────────────────────────────────
  interface WhatNowSuggestion { priority: "high" | "medium" | "low"; icon: string; title: string; reasoning: string; actionKey?: "davis" | "traces" | "patterns" | "deepDive" | "forecast"; }
  const whatNowSuggestions = useMemo((): WhatNowSuggestion[] => {
    const scores = assessment.heatScores;
    if (!scores.length) return [];
    const hotIdx = scores.reduce((pi, v, i, arr) => v > arr[pi] ? i : pi, 0);
    const hotScore = scores[hotIdx];
    const detail = assessment.bucketDetails[hotIdx];
    const suggestions: WhatNowSuggestion[] = [];

    // Active Davis problems
    if (davisProblems && davisProblems.count > 0) {
      suggestions.push({ priority: "high", icon: "🚨", title: `${davisProblems.count} active Davis problem${davisProblems.count > 1 ? "s" : ""} — investigate immediately`, reasoning: davisProblems.titles.slice(0, 2).join(" · "), actionKey: "davis" });
    }

    // Deployment near hot bucket
    if (deploymentBuckets?.[hotIdx] || (hotIdx > 0 && deploymentBuckets?.[hotIdx - 1])) {
      suggestions.push({ priority: "high", icon: "🚀", title: "Deployment detected near peak bucket — consider rollback", reasoning: `A deployment was recorded in or just before bucket ${hotIdx + 1}, which has the highest heat score (${hotScore.toFixed(2)}σ)`, actionKey: "traces" });
    }

    // Error-dominant spike
    const errorMs = detail?.metrics.filter(m => !m.isTraffic && m.zScore > 1.5 && /error|fail/i.test(m.label)) ?? [];
    if (errorMs.length) {
      suggestions.push({ priority: "high", icon: "🔴", title: `Open distributed traces — ${errorMs[0].label} is at ${errorMs[0].zScore.toFixed(1)}σ`, reasoning: "Traces will show which requests are failing and which downstream calls are involved", actionKey: "traces" });
    }

    // Latency without traffic
    const latMs = detail?.metrics.filter(m => !m.isTraffic && m.zScore > 1.5 && /latenc|response.time/i.test(m.label)) ?? [];
    const trafMs = detail?.metrics.filter(m => m.isTraffic && m.zScore > 1) ?? [];
    if (latMs.length && !trafMs.length) {
      suggestions.push({ priority: "high", icon: "⏱", title: "Latency spike without traffic increase — check upstream dependencies", reasoning: "When latency rises without traffic, the cause is usually a slow dependency, database query, or resource contention", actionKey: "deepDive" });
    }

    // Multiple buckets elevated — suggest patterns
    const elevatedCount = scores.filter(z => z >= 1.5).length;
    if (elevatedCount >= 3) {
      suggestions.push({ priority: "medium", icon: "🗂", title: `Run All-Bucket Patterns — ${elevatedCount} buckets are elevated`, reasoning: "Patterns will reveal whether this is a recurring issue or a new trend, and show peak hours and affected services", actionKey: "patterns" });
    }

    // Critical items without other high suggestions
    if (assessment.redItems.length > 0 && suggestions.filter(s => s.priority === "high").length === 0) {
      suggestions.push({ priority: "high", icon: "🔴", title: `${assessment.redItems.length} critical metric${assessment.redItems.length > 1 ? "s" : ""} — open Deep Dive to find root cause`, reasoning: assessment.redItems.slice(0, 2).map(i => i.title).join(" · "), actionKey: "deepDive" });
    }

    // Healthy but traffic elevated — reassure
    if (hotScore < 1.5 && trafMs.length && assessment.redItems.length === 0) {
      suggestions.push({ priority: "low", icon: "✅", title: "Traffic elevated but all SLOs are holding — continue monitoring", reasoning: "No metric degradation detected alongside the traffic increase. Recheck in 15–30 minutes if traffic remains elevated" });
    }

    // Forecast if single metric is trending up across buckets
    if (assessment.heatScores.length >= 4) {
      const last3 = scores.slice(-3);
      const trending = last3.every((v, i) => i === 0 || v > last3[i - 1]);
      if (trending && last3[2] > 1.0) {
        suggestions.push({ priority: "medium", icon: "📈", title: "Heat is trending up across recent buckets — run Forecast", reasoning: "The last 3 intervals show rising heat. Use Forecast to project whether this continues or self-corrects", actionKey: "forecast" });
      }
    }

    return suggestions.sort((a, b) => ({ high: 0, medium: 1, low: 2 }[a.priority] - { high: 0, medium: 1, low: 2 }[b.priority])).slice(0, 5);
  }, [assessment, davisProblems, deploymentBuckets]);

  // ─── Handoff message builder ───────────────────────────────────────────────
  const buildHandoffText = useCallback(() => {
    const scores = assessment.heatScores;
    const topBuckets = [...scores.map((z, i) => ({ z, i }))].sort((a, b) => b.z - a.z).slice(0, 3);
    const ts = new Date().toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const lines: string[] = [
      `*NavigatorIQ Shift Handoff — ${personaLabel} — ${ts}*`,
      `> Health: ${assessment.overallHealth === "red" ? "🔴 Critical" : assessment.overallHealth === "yellow" ? "🟡 Warning" : "🟢 Healthy"} · ${assessment.redItems.length} critical · ${assessment.yellowItems.length} warning · ${assessment.greenItems.length} healthy`,
      "",
    ];
    if (topBuckets.length) {
      lines.push("*Top Activity Buckets:*");
      topBuckets.forEach(({ z, i }) => {
        const detail = assessment.bucketDetails[i];
        const topM = detail?.metrics.filter(m => !m.isTraffic && m.zScore > 0).sort((a, b) => b.zScore - a.zScore)[0];
        const deploy = deploymentBuckets?.[i] ? " 🚀" : "";
        lines.push(`• Bucket ${i + 1}${deploy} — *${z.toFixed(2)}σ*${topM ? ` — ${topM.label} +${topM.zScore.toFixed(1)}σ` : ""}`);
      });
      lines.push("");
    }
    if (davisProblems && davisProblems.count > 0) {
      lines.push(`*Active Davis Problems:* ${davisProblems.count} open`);
      davisProblems.titles.slice(0, 3).forEach(t => lines.push(`• ${t}`));
      lines.push("");
    }
    if (assessment.redItems.length) {
      lines.push("*Critical Metrics:*");
      assessment.redItems.slice(0, 4).forEach(item => lines.push(`• ${item.title}`));
      lines.push("");
    }
    if (assessment.narrative) {
      lines.push(`*Analysis:* ${assessment.narrative}`);
      lines.push("");
    }
    lines.push(`_Generated by NavigatorIQ v${assessment.heatScores.length ? assessment.heatScores.length + " buckets analyzed" : "assessment"}_`);
    return lines.join("\n");
  }, [assessment, personaLabel, davisProblems, deploymentBuckets]);

  if (isLoading) {
    return <LoadingSpinner message="Running assessment queries…" size="lg" />;
  }

  if (!assessment.dataAvailable) {
    return (
      <div style={{ padding: 32, textAlign: "center", color: "rgba(255,255,255,0.4)" }}>
        <div style={{ fontSize: 24, marginBottom: 8 }}>📭</div>
        <div style={{ fontSize: 14 }}>No data available for this timeframe.</div>
      </div>
    );
  }

  // Count includes traffic metrics visible in buckets (isTraffic items are excluded from
  // red/yellow/green items but are still monitored and shown in Why is this hot?)
  const trafficCount = heatMetrics
    ? heatMetrics.filter((m) => m.isTraffic && assessment.bucketDetails.some((bd) => bd.metrics.some((mm) => mm.label === m.label))).length
    : 0;
  const total = assessment.redItems.length + assessment.yellowItems.length + assessment.greenItems.length;
  const hasHeat = assessment.heatScores.length > 1;
  const selectedDetail: HeatBucketDetail | null =
    selectedBucket !== null && assessment.bucketDetails[selectedBucket]
      ? assessment.bucketDetails[selectedBucket]
      : null;

  return (
    <div>
      {isPartial && <div role="status" style={{ fontSize: 12, marginBottom: 10, color: "#C9D8F0" }}>Showing available metrics. Assessment and heat scores may change as remaining queries finish.</div>}
      <SectionHeader title="Activity & Spikes" description="Spot unusual intervals and investigate what drove them." expanded={activityOpen} controls={activityId} onToggle={() => setActivityOpen(v => !v)} />
      <div id={activityId} hidden={!activityOpen}>
      {/* IQ Banner */}
      <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 10, padding: "14px 20px", marginBottom: 20, display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 180 }}>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.35)", marginBottom: 4 }}>NavigatorIQ Launcher Assessment</div>
          <HealthBadge health={assessment.overallHealth} />
        </div>
        {assessment.heatScores.length > 1 && (
          <div title={"Activity heat sparkline " + String.fromCharCode(8212) + " line mirrors the bar graph below. Click a pill to focus that bucket."}>
            <HealthSparkline
              readings={healthReadings ?? []}
              currentScore={assessment.healthScore}
              health={assessment.overallHealth}
              heatScores={assessment.heatScores}
              onPeakClick={handlePillClick}
              onBestClick={handlePillClick}
            />
          </div>
        )}
      </div>

      {/* Clickable heat strip */}
      {hasHeat && (
        <ClickableHeatStrip
          scores={assessment.heatScores}
          bucketDetails={assessment.bucketDetails}
          bucketLabel={assessment.bucketLabel}
          selectedBucket={selectedBucket}
          onSelectBucket={handleSelectBucket}
          onAssist={stripPills?.hidden.includes("hotnessAssist") ? undefined : () => setAssistOpen(true)}
          onDeepDive={stripPills?.hidden.includes("deepDive") ? undefined : () => { setPriorityCandidate(null); setDeepDiveOpen(true); }}
          onForecast={(disableHistoricalTools || stripPills?.hidden.includes("forecast")) ? undefined : () => setForecastOpen(true)}
          onCalendar={(disableHistoricalTools || stripPills?.hidden.includes("heatmap")) ? undefined : () => setCalendarOpen(true)}
          onHotspot={(assessment.heatScores.length > 0 && !stripPills?.hidden.includes("hotspot")) ? handleHotspot : undefined}
          onQuietNow={(assessment.heatScores.length > 0 && !stripPills?.hidden.includes("quietNow")) ? handleQuietNow : undefined}
          onPattern={stripPills?.hidden.includes("patterns") ? undefined : () => setPatternOpen(true)}
          onBriefing={stripPills?.hidden.includes("briefing") ? undefined : () => setBriefingOpen(true)}
          onWorstBucket={(assessment.heatScores.length > 0 && !stripPills?.hidden.includes("worstBuckets")) ? () => setWorstBucketOpen(true) : undefined}
          onWhatNow={(assessment.heatScores.length > 0 && !stripPills?.hidden.includes("whatNow")) ? () => setWhatNowOpen(true) : undefined}
          onHandoff={stripPills?.hidden.includes("handoff") ? undefined : () => { setHandoffCopied(false); setHandoffOpen(true); }}
          deploymentBuckets={deploymentBuckets}
          davisProblemCounts={davisProblemCounts}
          davisProblems={davisProblems}
          flashBucket={flashBucket}
          onZoomRange={onZoomRange}
          visible={activityOpen}
          pillOrder={stripPills?.order}
        />
      )}
      </div>

      <SectionHeader
        title="Timeframe Assessment"
        description="Review overall health and metric status for the selected timeframe."
        expanded={timeframeOpen}
        controls={timeframeId}
        onToggle={() => setTimeframeOpen(v => !v)}
        summary={
          <span title="Assessment item counts: Critical + Warning + Healthy." style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
            {[{ v: assessment.redItems.length, label: "Critical", color: "#F87171" }, { v: assessment.yellowItems.length, label: "Warning", color: "#FBBF24" }, { v: assessment.greenItems.length, label: "Healthy", color: "#34D399" }, { v: total, label: "Total", color: "#d0d8e8" }].map((s) => (
              <span key={s.label} style={{ fontSize: 12, fontWeight: 600, color: s.color, whiteSpace: "nowrap" }}>{s.v} {s.label}</span>
            ))}
          </span>
        }
      />
      <div id={timeframeId} hidden={!timeframeOpen}>
      <section style={{ padding: 16, marginBottom: 16, background: "rgba(69,137,255,0.07)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 8, color: "#e8eeff" }}>
        <strong>Investigate next</strong>
        <div style={{ fontSize: 12, marginTop: 4 }}>Ranked by assessment severity, then supported All-Bucket Patterns episode counts, displayed buckets at or above {deepDiveRiskZ}σ, and peak score. History needs at least 20 valid buckets and 75% coverage to influence rank. Impact is not inferred. No additional scans are run.</div>
        {!priorities.length ? <div style={{ marginTop: 8 }}>No critical or warning findings are available for this timeframe.</div> : priorities.map(({ item, bucketIndex, peakZ, elevatedBuckets, displayedBuckets, history }, index) => {
          const matches = heatMetrics?.filter(value => value.label === item.metricLabel) ?? [];
          const metric = matches.length === 1 ? matches[0] : undefined;
          return <div key={`${item.title}:${index}`} style={{ marginTop: 10, padding: 12, background: "rgba(255,255,255,0.04)", borderRadius: 6 }}>
            <strong>{index + 1}. {item.title}</strong> · {item.severity === "red" ? "Critical" : "Warning"}
            {displayedBuckets > 0 && <div>{elevatedBuckets}/{displayedBuckets} displayed buckets at or above {deepDiveRiskZ}σ · peak {peakZ?.toFixed(2)}σ. Displayed buckets are not a data-coverage measure.</div>}
            {history ? <div>All-Bucket Patterns: {history.episodes} episodes, {history.elevated}/{history.valid} valid buckets elevated, {history.valid}/{history.total} covered · {history.scope}.{!historySupportsRanking(history) && " Insufficient historical coverage for ranking."}</div>
              : <div>Historical recurrence is unavailable for this finding; run or review All-Bucket Patterns for details.</div>}
            <div>{item.detail}</div>
            {item.recommendation && <div><strong>Suggested next step:</strong> {item.recommendation}</div>}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
              {bucketIndex !== undefined && <AppButton label={`Open bucket ${bucketIndex + 1}`} onClick={() => handleSelectBucket(bucketIndex)} color="#4589FF" />}
              {bucketIndex !== undefined && metric && <AppButton label="Open Deep Dive" onClick={() => { setPriorityCandidate({ metric, bucketIndex, score: peakZ ?? 0 }); setDeepDiveOpen(true); }} color="#4589FF" />}
              {item.builtinAppPath && <AppButton label={item.builtinAppLabel ?? "Open App"} onClick={() => window.open(`${getEnvironmentUrl()}/ui/apps/${item.builtinAppPath}`, "_blank", "noopener,noreferrer")} color="#4589FF" />}
            </div>
          </div>;
        })}
      </section>
      {/* Narrative */}
      {assessment.narrative && <TypewriterNarrative text={assessment.narrative} />}

      {/* Severity sections */}
      {(() => {
        const recoveringItems = [
          ...assessment.yellowItems.filter(i => i.recovering),
          ...assessment.greenItems.filter(i => i.recovering),
        ];
        const visibleYellow = assessment.yellowItems.filter(i => !i.recovering);
        const visibleGreen = assessment.greenItems.filter(i => !i.recovering);
        return (
          <>
            {(assessment.redItems.length > 0 || assessment.yellowItems.length > 0) && (
              <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 6 }}>
                <button
                  onClick={() => setFocusRed(v => !v)}
                  style={{ fontSize: 11, fontWeight: 600, padding: "3px 10px", borderRadius: 5, cursor: "pointer", background: focusRed ? "rgba(239,68,68,0.15)" : "rgba(255,255,255,0.05)", border: `1px solid ${focusRed ? "rgba(239,68,68,0.4)" : "rgba(255,255,255,0.15)"}`, color: focusRed ? "#F87171" : "rgba(255,255,255,0.4)", transition: "all 0.15s" }}
                  title={focusRed ? "Show all items" : ("Hide green items " + String.fromCharCode(8212) + " focus on what needs attention")}
                >
                  {focusRed ? String.fromCharCode(9679) + " Focus mode" : "Focus mode"}
                </button>
              </div>
            )}
            <SeveritySection severity="red" items={assessment.redItems} label="Needs Immediate Attention" defaultOpen={true} onForecast={onForecast} onUpdateThreshold={onUpdateThreshold} />
            {!focusRed && <SeveritySection severity="yellow" items={visibleYellow} label="Potential Issues" defaultOpen={assessment.redItems.length === 0} onForecast={onForecast} onUpdateThreshold={onUpdateThreshold} />}
            {!focusRed && recoveringItems.length > 0 && <SeveritySection severity="recovering" items={recoveringItems} label="Recovering" defaultOpen={false} onForecast={onForecast} onUpdateThreshold={onUpdateThreshold} />}
            {!focusRed && <SeveritySection severity="green" items={visibleGreen} label="Environment Healthy" defaultOpen={assessment.redItems.length === 0 && assessment.yellowItems.length === 0} onForecast={onForecast} onUpdateThreshold={onUpdateThreshold} />}
          </>
        );
      })()}
      </div>

      {/* Deployment Assessment */}
      {deploymentBuckets && deploymentBuckets.some((d) => d) && (
        <DeploymentAssessment deploymentBuckets={deploymentBuckets} heatScores={assessment.heatScores} bucketLabel={assessment.bucketLabel} bucketDetails={assessment.bucketDetails} onSelectBucket={handleSelectBucket} />
      )}

      {davisProblemCounts && davisProblemCounts.some((count) => count > 0) && (
        <ProblemAssessment counts={davisProblemCounts} heatScores={assessment.heatScores} bucketLabel={assessment.bucketLabel} bucketDetails={assessment.bucketDetails} onSelectBucket={handleSelectBucket} from={from} bucketMs={bucketMs} />
      )}

      {/* Saved Watchpoints */}
      {Boolean(watchpointContext?.loading || watchpointContext?.error || (watchpointContext?.items.filter(i => i.persona === watchpointContext.persona).length ?? 0) > 0) && (
        <>
          <SectionHeader
            title="Saved Watchpoints"
            description="Evaluated on app open or refresh using new data only, up to the latest 30 days. No alerts are created."
            expanded={watchpointsOpen}
            controls={watchpointsId}
            onToggle={() => setWatchpointsOpen(v => !v)}
          />
          <div id={watchpointsId} hidden={!watchpointsOpen}>
            <WatchpointsOverview appName={appName} headless />
          </div>
        </>
      )}

      {/* Bucket diagnosis panel */}
      {diagOpen && selectedDetail && (
        <BucketDiagPanel
          detail={selectedDetail}
          bucketLabel={assessment.bucketLabel}
          pos={diagDrag.pos}
          onDragStart={diagDrag.onDragStart}
          onClose={() => { setDiagOpen(false); setSelectedBucket(null); }}
          heatMetrics={heatMetrics}
          personaLabel={personaLabel}
          intervalMinutes={Math.round(bucketMs / 60000)}
          from={from}
          to={to}
          deepDiveRiskZ={deepDiveRiskZ}
          deepDiveLookback={deepDiveLookback}
          ftrPills={ftrPills}
        />
      )}

      {deepDiveOpen && <DeepDivePanel metrics={heatMetrics ?? []} candidates={priorityCandidate ? [priorityCandidate] : deepDiveCandidates} resolveTarget={resolveDeepDiveTarget} from={from} to={to} bucketMs={bucketMs} riskZ={deepDiveRiskZ} lookback={deepDiveLookback} analysisDays={computedDeepDiveAnalysisDays} showAllBucketPatterns onClose={() => { setDeepDiveOpen(false); setPriorityCandidate(null); }} />}
      {patternOpen && <DeepDivePanel metrics={heatMetrics ?? []} candidates={deepDiveCandidates} resolveTarget={resolveDeepDiveTarget} from={from} to={to} bucketMs={bucketMs} riskZ={deepDiveRiskZ} lookback={deepDiveLookback} analysisDays={computedDeepDiveAnalysisDays} showAllBucketPatterns initialMode="patterns" onClose={() => setPatternOpen(false)} />}

      {/* Hotspot FTR modals */}
      {hotspotExplore?.kind === "metric" && (
        <ExploreModal metricKey={hotspotExplore.key} metricLabel={hotspotExplore.label} personaLabel={personaLabel} from={from} to={to} dimensionConfig={hotspotExplore.dimensionConfig} drilldownLinkTemplate={hotspotExplore.drilldownLinkTemplate} heatMetrics={heatMetrics} bucketIndex={hotspotBucketIdx} bucketMs={bucketMs} bucketFrom={hotspotExplore.bucketRange?.from} bucketTo={hotspotExplore.bucketRange?.to} riskZ={deepDiveRiskZ} lookback={deepDiveLookback} analysisDays={computedDeepDiveAnalysisDays} ftrPills={ftrPills} onClose={() => { setHotspotExplore(null); setSelectedBucket(null); onGhsClose?.(); }} />
      )}
      {hotspotExplore?.kind === "dql" && (
        <DqlExploreModal query={hotspotExplore.query} metric={hotspotExplore.metric} personaLabel={personaLabel} from={from} to={to} bucketFrom={hotspotExplore.bucketRange?.from} bucketTo={hotspotExplore.bucketRange?.to} onClose={() => { setHotspotExplore(null); setSelectedBucket(null); onGhsClose?.(); }} heatMetrics={heatMetrics} bucketIndex={hotspotBucketIdx} bucketMs={bucketMs} riskZ={deepDiveRiskZ} lookback={deepDiveLookback} analysisDays={computedDeepDiveAnalysisDays} ftrPills={ftrPills} />
      )}
      {hotspotExplore?.kind === "conversion" && (
        <ConversionExploreModal metric={hotspotExplore.metric} personaLabel={personaLabel} from={from} to={to} bucketFrom={hotspotExplore.bucketRange?.from} bucketTo={hotspotExplore.bucketRange?.to} interval={`${Math.round(bucketMs / 60000)}m`} onClose={() => { setHotspotExplore(null); setSelectedBucket(null); onGhsClose?.(); }} heatMetrics={heatMetrics} bucketIndex={hotspotBucketIdx} bucketMs={bucketMs} riskZ={deepDiveRiskZ} lookback={deepDiveLookback} analysisDays={computedDeepDiveAnalysisDays} ftrPills={ftrPills} />
      )}

      {/* Quiet Now FTR modals */}
      {quietExplore?.kind === "metric" && (
        <ExploreModal metricKey={quietExplore.key} metricLabel={quietExplore.label} personaLabel={personaLabel} from={from} to={to} dimensionConfig={quietExplore.dimensionConfig} drilldownLinkTemplate={quietExplore.drilldownLinkTemplate} heatMetrics={heatMetrics} bucketIndex={quietBucketIdx} bucketMs={bucketMs} bucketFrom={quietExplore.bucketRange?.from} bucketTo={quietExplore.bucketRange?.to} riskZ={deepDiveRiskZ} lookback={deepDiveLookback} analysisDays={computedDeepDiveAnalysisDays} ftrPills={ftrPills} onClose={() => setQuietExplore(null)} />
      )}
      {quietExplore?.kind === "dql" && (
        <DqlExploreModal query={quietExplore.query} metric={quietExplore.metric} personaLabel={personaLabel} from={from} to={to} bucketFrom={quietExplore.bucketRange?.from} bucketTo={quietExplore.bucketRange?.to} onClose={() => setQuietExplore(null)} heatMetrics={heatMetrics} bucketIndex={quietBucketIdx} bucketMs={bucketMs} riskZ={deepDiveRiskZ} lookback={deepDiveLookback} analysisDays={computedDeepDiveAnalysisDays} ftrPills={ftrPills} />
      )}
      {quietExplore?.kind === "conversion" && (
        <ConversionExploreModal metric={quietExplore.metric} personaLabel={personaLabel} from={from} to={to} bucketFrom={quietExplore.bucketRange?.from} bucketTo={quietExplore.bucketRange?.to} interval={`${Math.round(bucketMs / 60000)}m`} onClose={() => setQuietExplore(null)} heatMetrics={heatMetrics} bucketIndex={quietBucketIdx} bucketMs={bucketMs} riskZ={deepDiveRiskZ} lookback={deepDiveLookback} analysisDays={computedDeepDiveAnalysisDays} ftrPills={ftrPills} />
      )}

      {/* Briefing panel */}
      {briefingOpen && createPortal(
        <PopupWindow style={{ position: "fixed", left: briefingDrag.pos.x, top: briefingDrag.pos.y, zIndex: 9990, background: "#14182e", border: "1px solid rgba(99,102,241,0.4)", borderRadius: 12, color: "#e8eeff", width: 520, maxWidth: "90vw", padding: 20, fontSize: 13 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, cursor: "grab" }} onMouseDown={briefingDrag.onDragStart}>
            <strong style={{ fontSize: 16 }}>📋 Assessment Briefing</strong>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <button onClick={() => {
                const h = assessment.overallHealth;
                const healthLabel = h === "red" ? "Critical" : h === "yellow" ? "Warning" : "Healthy";
                let html = `<h1>Assessment Briefing \u2014 ${htmlEsc(personaLabel)}</h1><p class="meta">Generated: ${new Date().toLocaleString()}</p>`;
                html += `<p><strong>Overall Health:</strong> ${healthLabel}</p>`;
                html += `<p>Critical: <strong>${assessment.redItems.length}</strong> &nbsp;|&nbsp; Warning: <strong>${assessment.yellowItems.length}</strong> &nbsp;|&nbsp; Healthy: <strong>${assessment.greenItems.length}</strong></p>`;
                const topBuckets = [...assessment.heatScores.map((z, i) => ({ z, i }))].sort((a, b) => b.z - a.z).slice(0, 5);
                if (topBuckets.length) {
                  html += `<h3>Top 5 Hottest Buckets</h3><ol>`;
                  topBuckets.forEach(({ z, i }) => {
                    const d = assessment.bucketDetails[i];
                    const topM = d?.metrics.filter(m => !m.isTraffic && m.zScore > 0).sort((a, b) => b.zScore - a.zScore)[0];
                    html += `<li>Bucket ${i + 1} \u2014 ${z.toFixed(2)}\u03C3${topM ? ` \u2014 ${htmlEsc(topM.label)} (${topM.zScore.toFixed(2)}\u03C3)` : ""}</li>`;
                  });
                  html += `</ol>`;
                }
                if (assessment.narrative) html += `<h3>Narrative</h3><p>${htmlEsc(assessment.narrative)}</p>`;
                printPanel(`Assessment Briefing \u2014 ${personaLabel}`, html);
              }} style={{ background: "rgba(99,102,241,0.15)", border: "1px solid rgba(99,102,241,0.4)", borderRadius: 5, color: "#818cf8", fontSize: 11, fontWeight: 600, padding: "3px 9px", cursor: "pointer" }}>📄 PDF</button>
              <PopupCloseButton onClick={() => setBriefingOpen(false)} style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", fontSize: 22 }}>×</PopupCloseButton>
            </div>
          </div>
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" as const, color: "rgba(255,255,255,0.35)", marginBottom: 6 }}>Overall Health</div>
            <HealthBadge health={assessment.overallHealth} />
          </div>
          <div style={{ display: "flex", gap: 16, marginBottom: 16 }}>
            {[{ v: assessment.redItems.length, label: "Critical", color: "#F87171" }, { v: assessment.yellowItems.length, label: "Warning", color: "#FBBF24" }, { v: assessment.greenItems.length, label: "Healthy", color: "#34D399" }].map(s => (
              <div key={s.label} style={{ textAlign: "center" as const }}>
                <div style={{ fontSize: 22, fontWeight: 700, color: s.color }}>{s.v}</div>
                <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)" }}>{s.label}</div>
              </div>
            ))}
          </div>
          {assessment.heatScores.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" as const, color: "rgba(255,255,255,0.35)", marginBottom: 6 }}>Top 5 Hottest Buckets</div>
              {[...assessment.heatScores.map((z, i) => ({ z, i }))].sort((a, b) => b.z - a.z).slice(0, 5).map(({ z, i }, rank) => {
                const detail = assessment.bucketDetails[i];
                const topM = detail?.metrics.filter(m => !m.isTraffic && m.zScore > 0).sort((a, b) => b.zScore - a.zScore)[0];
                return (
                  <div key={i} style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 5, fontSize: 12 }}>
                    <span style={{ color: "rgba(255,255,255,0.3)", minWidth: 14 }}>{rank + 1}.</span>
                    <span style={{ color: "rgba(255,255,255,0.7)" }}>Bucket {i + 1}</span>
                    <span style={{ color: z >= 2.5 ? "#FF073A" : z >= 1.5 ? "#FF3D9A" : "#FFF04D", fontWeight: 700 }}>{z.toFixed(2)}σ</span>
                    {topM && <span style={{ color: "rgba(255,255,255,0.4)", fontSize: 11 }}>· {topM.label} ({topM.zScore.toFixed(2)}σ)</span>}
                  </div>
                );
              })}
            </div>
          )}
          {assessment.narrative && (
            <div style={{ borderTop: "1px solid rgba(255,255,255,0.08)", paddingTop: 12, fontSize: 12, color: "rgba(255,255,255,0.6)", lineHeight: 1.6 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" as const, color: "rgba(255,255,255,0.35)", marginBottom: 6 }}>Narrative</div>
              {assessment.narrative}
            </div>
          )}
        </PopupWindow>,
        document.body
      )}

      {/* Worst Buckets panel */}
      {worstBucketOpen && createPortal(
        <PopupWindow style={{ position: "fixed", left: worstBucketDrag.pos.x, top: worstBucketDrag.pos.y, zIndex: 9990, background: "#14182e", border: "1px solid rgba(251,191,36,0.4)", borderRadius: 12, color: "#e8eeff", width: 480, maxWidth: "90vw", padding: 20, fontSize: 13 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, cursor: "grab" }} onMouseDown={worstBucketDrag.onDragStart}>
            <strong style={{ fontSize: 16 }}>📊 Worst Buckets</strong>
            <PopupCloseButton onClick={() => setWorstBucketOpen(false)} style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", fontSize: 22 }}>×</PopupCloseButton>
          </div>
          <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginBottom: 12 }}>Top 5 hottest {assessment.bucketLabel} intervals by heat score. Click to select a bucket.</div>
          {[...assessment.heatScores.map((z, i) => ({ z, i }))].sort((a, b) => b.z - a.z).slice(0, 5).map(({ z, i }, rank) => {
            const detail = assessment.bucketDetails[i];
            const drivers = detail?.metrics.filter(m => !m.isTraffic && m.zScore > 0).sort((a, b) => b.zScore - a.zScore).slice(0, 3) ?? [];
            return (
              <button key={i} onClick={() => { handleSelectBucket(i); setWorstBucketOpen(false); }} style={{ display: "block", width: "100%", textAlign: "left" as const, background: selectedBucket === i ? "rgba(251,191,36,0.1)" : "rgba(255,255,255,0.03)", border: `1px solid ${selectedBucket === i ? "rgba(251,191,36,0.4)" : "rgba(255,255,255,0.08)"}`, borderRadius: 8, padding: "10px 14px", marginBottom: 8, cursor: "pointer", color: "#e8eeff" }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginBottom: 4 }}>
                  <span style={{ color: "rgba(255,255,255,0.3)", fontSize: 11 }}>#{rank + 1}</span>
                  <span style={{ fontWeight: 700 }}>Bucket {i + 1}</span>
                  <span style={{ color: z >= 2.5 ? "#FF073A" : z >= 1.5 ? "#FF3D9A" : "#FFF04D", fontWeight: 700, fontSize: 15 }}>{z.toFixed(2)}σ</span>
                </div>
                {drivers.length > 0 && (
                  <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)" }}>
                    {drivers.map(m => `${m.label} (${m.zScore.toFixed(1)}σ)`).join(" · ")}
                  </div>
                )}
              </button>
            );
          })}
        </PopupWindow>,
        document.body
      )}

      {/* What Now panel */}
      {whatNowOpen && createPortal(
        <PopupWindow style={{ position: "fixed", left: whatNowDrag.pos.x, top: whatNowDrag.pos.y, zIndex: 9990, background: "#14182e", border: "1px solid rgba(16,185,129,0.4)", borderRadius: 12, color: "#e8eeff", width: 520, maxWidth: "92vw", padding: 20, fontSize: 13 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, cursor: "grab" }} onMouseDown={whatNowDrag.onDragStart}>
            <div>
              <strong style={{ fontSize: 16 }}>🧭 What Now?</strong>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>Suggested next actions based on current findings</div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <button onClick={() => {
                let html = `<h1>What Now? \u2014 ${htmlEsc(personaLabel)}</h1><p class="meta">Generated: ${new Date().toLocaleString()}</p>`;
                if (whatNowSuggestions.length === 0) {
                  html += `<p>No specific actions identified \u2014 system appears healthy.</p>`;
                } else {
                  whatNowSuggestions.forEach(s => {
                    html += `<div class="card card-${s.priority}"><p class="card-title">${htmlEsc(s.icon)} ${htmlEsc(s.title)}</p><p class="card-reason">${htmlEsc(s.reasoning)}</p></div>`;
                  });
                }
                html += `<p style="font-size:11px;color:#aaa;margin-top:16px">Suggestions are rule-based: Davis problems, deployments, metric patterns, and trend direction.</p>`;
                printPanel(`What Now? \u2014 ${personaLabel}`, html);
              }} style={{ background: "rgba(16,185,129,0.12)", border: "1px solid rgba(16,185,129,0.35)", borderRadius: 5, color: "#10b981", fontSize: 11, fontWeight: 600, padding: "3px 9px", cursor: "pointer" }}>📄 PDF</button>
              <PopupCloseButton onClick={() => setWhatNowOpen(false)} style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", fontSize: 22 }}>×</PopupCloseButton>
            </div>
          </div>
          {whatNowSuggestions.length === 0 ? (
            <div style={{ color: "rgba(255,255,255,0.4)", textAlign: "center" as const, padding: "16px 0" }}>No specific actions identified — system appears healthy.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column" as const, gap: 10 }}>
              {whatNowSuggestions.map((s, i) => (
                <div key={i} style={{ background: s.priority === "high" ? "rgba(239,68,68,0.07)" : s.priority === "medium" ? "rgba(251,191,36,0.07)" : "rgba(16,185,129,0.07)", border: `1px solid ${s.priority === "high" ? "rgba(239,68,68,0.25)" : s.priority === "medium" ? "rgba(251,191,36,0.2)" : "rgba(16,185,129,0.2)"}`, borderRadius: 8, padding: "10px 14px" }}>
                  <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                    <span style={{ fontSize: 18, flexShrink: 0, marginTop: 1 }}>{s.icon}</span>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 3 }}>{s.title}</div>
                      <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", lineHeight: 1.5 }}>{s.reasoning}</div>
                      {s.actionKey && (
                        <div style={{ marginTop: 8 }}>
                          {s.actionKey === "davis" && (
                            <button onClick={() => { try { window.open(`${getEnvironmentUrl()}/ui/apps/dynatrace.davis.problems/`, "_blank", "noopener,noreferrer"); } catch { window.open(`/ui/apps/dynatrace.davis.problems/`, "_blank", "noopener,noreferrer"); } }} style={{ background: "rgba(239,68,68,0.15)", border: "1px solid rgba(239,68,68,0.4)", borderRadius: 5, color: "#f87171", fontSize: 11, fontWeight: 600, padding: "3px 10px", cursor: "pointer" }}>🚨 Open Davis Problems →</button>
                          )}
                          {s.actionKey === "traces" && (
                            <button onClick={() => { try { window.open(`${getEnvironmentUrl()}/ui/apps/dynatrace.distributed-tracing/`, "_blank", "noopener,noreferrer"); } catch { window.open(`/ui/apps/dynatrace.distributed-tracing/`, "_blank", "noopener,noreferrer"); } }} style={{ background: "rgba(239,68,68,0.15)", border: "1px solid rgba(239,68,68,0.4)", borderRadius: 5, color: "#f87171", fontSize: 11, fontWeight: 600, padding: "3px 10px", cursor: "pointer" }}>🔍 Open Distributed Traces →</button>
                          )}
                          {s.actionKey === "patterns" && (
                            <button onClick={() => { setPatternOpen(true); setWhatNowOpen(false); }} style={{ background: "rgba(139,92,246,0.15)", border: "1px solid rgba(139,92,246,0.4)", borderRadius: 5, color: "#a78bfa", fontSize: 11, fontWeight: 600, padding: "3px 10px", cursor: "pointer" }}>🗂 Open Patterns →</button>
                          )}
                          {s.actionKey === "deepDive" && (
                            <button onClick={() => { setPriorityCandidate(null); setDeepDiveOpen(true); setWhatNowOpen(false); }} style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.4)", borderRadius: 5, color: "#7ab4ff", fontSize: 11, fontWeight: 600, padding: "3px 10px", cursor: "pointer" }}>🔬 Open Deep Dive →</button>
                          )}
                          {s.actionKey === "forecast" && (
                            <button onClick={() => { setForecastOpen(true); setWhatNowOpen(false); }} style={{ background: "rgba(99,102,241,0.15)", border: "1px solid rgba(99,102,241,0.4)", borderRadius: 5, color: "#a5b4fc", fontSize: 11, fontWeight: 600, padding: "3px 10px", cursor: "pointer" }}>📈 Open Forecast →</button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div style={{ marginTop: 10, fontSize: 10, color: "rgba(255,255,255,0.25)", borderTop: "1px solid rgba(255,255,255,0.06)", paddingTop: 10 }}>
            Suggestions are rule-based: Davis problems, deployments, metric patterns, and trend direction.
          </div>
        </PopupWindow>,
        document.body
      )}

      {/* Handoff panel */}
      {handoffOpen && createPortal(
        <PopupWindow style={{ position: "fixed", left: handoffDrag.pos.x, top: handoffDrag.pos.y, zIndex: 9990, background: "#14182e", border: "1px solid rgba(234,179,8,0.4)", borderRadius: 12, color: "#e8eeff", width: 560, maxWidth: "92vw", padding: 20, fontSize: 13 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14, cursor: "grab" }} onMouseDown={handoffDrag.onDragStart}>
            <div>
              <strong style={{ fontSize: 16 }}>📤 Shift Handoff</strong>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>Copy to Slack or paste anywhere</div>
            </div>
            <PopupCloseButton onClick={() => setHandoffOpen(false)} style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", fontSize: 22 }}>×</PopupCloseButton>
          </div>
          <pre style={{ background: "rgba(0,0,0,0.3)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 8, padding: "12px 14px", fontSize: 11, color: "#c9d8f0", lineHeight: 1.65, whiteSpace: "pre-wrap" as const, wordBreak: "break-word" as const, maxHeight: 340, overflowY: "auto" as const, margin: 0, fontFamily: "monospace" }}>
            {buildHandoffText()}
          </pre>
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <button onClick={() => { navigator.clipboard.writeText(buildHandoffText()).then(() => { setHandoffCopied(true); setTimeout(() => setHandoffCopied(false), 2500); }); }} style={{ flex: 1, background: handoffCopied ? "rgba(16,185,129,0.2)" : "rgba(234,179,8,0.15)", border: `1px solid ${handoffCopied ? "rgba(16,185,129,0.5)" : "rgba(234,179,8,0.4)"}`, borderRadius: 7, color: handoffCopied ? "#10b981" : "#eab308", fontSize: 12, fontWeight: 700, padding: "8px 0", cursor: "pointer", transition: "all 0.2s" }}>
              {handoffCopied ? "✓ Copied!" : "📋 Copy for Slack"}
            </button>
            <button onClick={() => { const w = window.open("", "_blank"); if (w) { w.document.write(`<pre style="font:13px/1.6 monospace;padding:20px;white-space:pre-wrap">${buildHandoffText().replace(/</g, "&lt;")}</pre>`); w.document.close(); } }} style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 7, color: "rgba(255,255,255,0.5)", fontSize: 12, fontWeight: 600, padding: "8px 14px", cursor: "pointer" }}>
              Open ↗
            </button>
            <button onClick={() => {
              const text = buildHandoffText();
              const html = `<h1>Shift Handoff \u2014 ${htmlEsc(personaLabel)}</h1><p class="meta">Generated: ${new Date().toLocaleString()}</p><pre>${htmlEsc(text)}</pre>`;
              printPanel(`Shift Handoff \u2014 ${personaLabel}`, html);
            }} style={{ background: "rgba(234,179,8,0.12)", border: "1px solid rgba(234,179,8,0.3)", borderRadius: 7, color: "#eab308", fontSize: 12, fontWeight: 600, padding: "8px 14px", cursor: "pointer" }}>
              📄 PDF
            </button>
          </div>
        </PopupWindow>,
        document.body
      )}

      {/* Hotness Assist panel */}
      {assistOpen && (
        <HotnessAssistPanel
          heatScores={assessment.heatScores}
          bucketDetails={assessment.bucketDetails}
          bucketLabel={assessment.bucketLabel}
          persona={persona}
          heatMetrics={heatMetrics}
          problems={davisProblems}
          intervalMinutes={Math.round(bucketMs / 60000)}
          pos={assistDrag.pos}
          onDragStart={assistDrag.onDragStart}
          onClose={() => setAssistOpen(false)}
        />
      )}

      {/* Forecast panel */}
      {forecastOpen && (
        <HotnessForecastPanel
          hotness={assessment.heatScores}
          bucketMs={bucketMs}
          pos={forecastDrag.pos}
          onDragStart={forecastDrag.onDragStart}
          onClose={() => setForecastOpen(false)}
          getRequeryData={getRequeryData}
        />
      )}

      {/* Calendar heatmap panel */}
      {calendarOpen && (
        <HotnessCalendarPanel
          heatScores={assessment.heatScores}
          bucketMs={bucketMs}
          pos={calendarDrag.pos}
          onDragStart={calendarDrag.onDragStart}
          onClose={() => setCalendarOpen(false)}
          getRequeryData={getRequeryData}
        />
      )}
    </div>
  );
}
