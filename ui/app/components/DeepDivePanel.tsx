import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { HeatMetricConfig } from "../types";
import { analyzeDeepDive } from "../deepDiveAnalysis";
import type { DeepDiveAnalysis, DeepDiveSeries, LeadingIndicator } from "../deepDiveAnalysis";
import { resolveDqlTimeframeEnd } from "../queries";
import { fetchDeepDiveContext, fetchDeepDiveSeries } from "./DeepDiveData";
import { useDetailQuery } from "./SegmentQueryContext";
import type { DetailQuery } from "./DqlDrillData";
import type { DeepDiveContext, DeepDiveTarget } from "./DeepDiveData";
import { PopupCloseButton, PopupWindow } from "./PopupWindow";
import { IndicatorChart, PairChart, SpikeTimeline } from "./DeepDiveCharts";
import { recurrenceInterval, validateWatchpoint } from "../deepDiveEvidence";
import { countExposure, overlappingProblems } from "../deepDiveContext";
import { AllBucketPatternsReport } from "./AllBucketPatternsReport";
import { formatQueryError, isScanLimitError } from "./HistoryChunkRetry";
import { withNoScanLimit } from "./DqlDrillData";
import { DimensionScanPanel } from "./DimensionScanPanel";
import { SaveWatchpointButton } from "./SaveWatchpointButton";
import { useWatchpoints } from "./WatchpointContext";
import { investigationKey } from "../investigateNext";
import type { InvestigationHistory } from "../investigateNext";
import { AnalysisWindowControl } from "./AnalysisWindowControl";

export interface DeepDiveCandidate {
  metric: HeatMetricConfig;
  bucketIndex: number;
  score: number;
}

interface Props {
  metrics: HeatMetricConfig[];
  candidates: DeepDiveCandidate[];
  target?: DeepDiveTarget;
  resolveTarget?: (candidate: DeepDiveCandidate, from: string, to: string, historyEnd: number, bucketMs: number, execute?: DetailQuery) => Promise<DeepDiveTarget | undefined>;
  from: string;
  to: string;
  bucketMs: number;
  riskZ: number;
  lookback: number;
  analysisDays?: number;
  configurableAnalysis?: boolean;
  showAllBucketPatterns?: boolean;
  initialMode?: "spike" | "patterns";
  onClose: () => void;
}

interface Result {
  candidate: DeepDiveCandidate;
  series: DeepDiveSeries[];
  analysis: DeepDiveAnalysis;
  errors: string[];
  startMs: number;
  endMs: number;
  currentIndex: number;
  target?: DeepDiveTarget;
  context: DeepDiveContext;
}

interface PatternsResult {
  key: string;
  series: DeepDiveSeries[];
  errors: string[];
  startMs: number;
  endMs: number;
  selectedFromMs: number;
  selectedToMs: number;
}

const card: React.CSSProperties = { padding: "12px 14px", background: "rgba(255,255,255,0.04)", borderRadius: 8, lineHeight: 1.5 };
const pct = (count: number, total: number) => total ? `${(count * 100 / total).toFixed(1)}%` : "not available";

function Indicators({ indicators, bucketMs }: { indicators: LeadingIndicator[]; bucketMs: number }) {
  if (!indicators.length) return <div>No leading indicators found with sufficient comparable history.</div>;
  return <ul style={{ margin: "6px 0", paddingLeft: 20 }}>{indicators.map(indicator => (
    <li key={indicator.label} style={{ marginBottom: 5 }}>
      <strong>{indicator.label}</strong>: {indicator.count}/{indicator.eligible} spike buckets ({pct(indicator.count, indicator.eligible)});
      {" "}preceded {indicator.baselineCount}/{indicator.baselineEligible} non-spike buckets ({pct(indicator.baselineCount, indicator.baselineEligible)}).
      {" "}Median lead: {((indicator.medianLeadBuckets ?? 0) * bucketMs / 60000).toFixed(1)} minutes.
      {" "}Episode-onset support: {indicator.episodeCount}/{indicator.episodeEligible} eligible episode starts ({pct(indicator.episodeCount, indicator.episodeEligible)}); starts after gaps or at the history boundary are excluded.
      {" "}Difference from the non-spike bucket baseline: {indicator.baselineEligible ? `${((indicator.count / indicator.eligible - indicator.baselineCount / indicator.baselineEligible) * 100).toFixed(1)} percentage points` : "unavailable"}.
    </li>
  ))}</ul>;
}

export function DeepDivePanel({ metrics, candidates, target, resolveTarget, from, to, bucketMs, riskZ, lookback, analysisDays: initialAnalysisDays, configurableAnalysis = false, showAllBucketPatterns = false, initialMode, onClose }: Props) {
  const [chosenDays, setChosenDays] = useState(30);
  const analysisDays = configurableAnalysis ? chosenDays : initialAnalysisDays;
  const execute = useDetailQuery();
  const metricsRef = useRef(metrics);
  useEffect(() => { metricsRef.current = metrics; });
  const watchpointContext = useWatchpoints();
  const recordInvestigation = watchpointContext?.recordInvestigation;
  const currentPersona = watchpointContext?.persona;
  const reportInvestigation = useCallback((history: InvestigationHistory[]) => {
    if (recordInvestigation && currentPersona) recordInvestigation(investigationKey(currentPersona, from, to, bucketMs, riskZ, lookback, metrics), history);
  }, [recordInvestigation, currentPersona, from, to, bucketMs, riskZ, lookback, metrics]);
  const [selected, setSelected] = useState(0);
  const [mode, setMode] = useState<"spike" | "patterns">(initialMode === "patterns" || (showAllBucketPatterns && candidates.length === 0) ? "patterns" : "spike");
  const [patternsRequested, setPatternsRequested] = useState(initialMode === "patterns" || (showAllBucketPatterns && candidates.length === 0));
  const [patternsResult, setPatternsResult] = useState<PatternsResult | null>(null);
  const [patternsLoading, setPatternsLoading] = useState(false);
  const [patternsError, setPatternsError] = useState<string | null>(null);
  const patternsKey = JSON.stringify([metrics, from, to, bucketMs, analysisDays]);
  const currentPatterns = patternsResult?.key === patternsKey ? patternsResult : null;
  const [noScanLimit, setNoScanLimit] = useState(false);
  const [spikeRetry, setSpikeRetry] = useState(false);
  const [patternsRetry, setPatternsRetry] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const selectedIndex = Math.min(selected, Math.max(0, candidates.length - 1));
  const candidate = candidates[selectedIndex];
  const reportRef = useRef<HTMLDivElement>(null);
  const currentResult = result?.candidate === candidate ? result : null;
  const [showAllEpisodes, setShowAllEpisodes] = useState(false);
  useEffect(() => {
    setSelected(index => Math.min(index, Math.max(0, candidates.length - 1)));
  }, [candidates.length]);
  const evidence = useMemo(() => {
    if (!currentResult) return null;
    const primary = currentResult.series.findIndex(item => item.label === currentResult.candidate.metric.label);
    const dailyBuckets = 86400000 / bucketMs;
    return {
      interval: Number.isInteger(dailyBuckets) ? recurrenceInterval(currentResult.analysis.timeline, dailyBuckets) : null,
      watchpoint: validateWatchpoint(currentResult.series, primary, riskZ, lookback, dailyBuckets),
      episodes: [...currentResult.analysis.episodeList].sort((a, b) => b.peak - a.peak || a.start - b.start),
      exposures: currentResult.context.impact.status === "available"
        ? currentResult.context.impact.data.map(item => countExposure(item, currentResult.analysis.timeline)) : [],
      problemEpisodes: currentResult.context.problems.status === "available"
        ? currentResult.analysis.episodeList.filter(episode => currentResult.context.problems.status === "available"
          && overlappingProblems(currentResult.context.problems.data, currentResult.startMs + episode.start * bucketMs, currentResult.startMs + episode.end * bucketMs).length > 0).length : null,
    };
  }, [currentResult, bucketMs, riskZ, lookback]);

  useEffect(() => {
    if (mode !== "spike") return;
    let active = true;
    const executor = noScanLimit ? withNoScanLimit(execute) : execute;
    async function run() {
      if (!candidate) throw new Error("No elevated spike with a configured metric is available.");
      const now = Date.now();
      const start = resolveDqlTimeframeEnd(from, now);
      const endMs = Math.floor(resolveDqlTimeframeEnd(to, now) / bucketMs) * bucketMs;
      const bucketStart = Math.floor(start / bucketMs) * bucketMs + candidate.bucketIndex * bucketMs;
      const bucketEnd = bucketStart + bucketMs;
      const resolved = target ?? (resolveTarget ? await resolveTarget(candidate, JSON.stringify(new Date(bucketStart).toISOString()), JSON.stringify(new Date(bucketEnd).toISOString()), endMs, bucketMs, executor) : undefined);
      const history = await fetchDeepDiveSeries(metricsRef.current, resolved, endMs, bucketMs, analysisDays ?? 30, executor);
      const primary = history.series.findIndex(item => item.label === candidate.metric.label);
      if (primary < 0) throw new Error(`Could not load ${candidate.metric.label} history. ${history.errors.join(" ")}`);
      const currentIndex = Math.floor((bucketStart - history.startMs) / bucketMs);
      const analysis = analyzeDeepDive(history.series, primary, currentIndex, riskZ, lookback);
      if (!analysis.valid) throw new Error(`No valid ${candidate.metric.label} buckets were returned for the requested ${analysisDays ?? 30} days.`);
      const context = await fetchDeepDiveContext(metricsRef.current, history.series, resolved, history.startMs, endMs, bucketMs, currentIndex, executor);
      return { ...history, analysis, context, endMs, currentIndex, target: resolved, candidate };
    }
    setLoading(true);
    setShowAllEpisodes(false);
    setResult(null);
    setError(null);
    setSpikeRetry(false);
    run().then(value => { if (active) setResult(value); }).catch(reason => {
      if (active) {
        setError(formatQueryError(reason));
        if (isScanLimitError(reason) && !noScanLimit) setSpikeRetry(true);
      }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [candidate, target, resolveTarget, from, to, bucketMs, riskZ, lookback, analysisDays, mode, execute, noScanLimit]);

  useEffect(() => {
    if (!patternsRequested) return;
    let active = true;
    setPatternsLoading(true);
    setPatternsError(null);
    setPatternsResult(null);
    setPatternsRetry(false);
    const pExecutor = noScanLimit ? withNoScanLimit(execute) : execute;
    async function runPatterns(): Promise<PatternsResult> {
      const now = Date.now();
      const selectedFromMs = resolveDqlTimeframeEnd(from, now);
      const selectedToMs = resolveDqlTimeframeEnd(to, now);
      const endMs = Math.floor(selectedToMs / bucketMs) * bucketMs;
      const history = await fetchDeepDiveSeries(metricsRef.current, undefined, endMs, bucketMs, analysisDays ?? 30, pExecutor);
      return { ...history, key: patternsKey, endMs, selectedFromMs, selectedToMs };
    }
    runPatterns()
      .then(result => {
        if (active) setPatternsResult(result);
      })
      .catch(reason => {
        if (active) {
          setPatternsError(formatQueryError(reason));
          if (isScanLimitError(reason) && !noScanLimit) setPatternsRetry(true);
        }
      })
      .finally(() => { if (active) setPatternsLoading(false); });
    return () => { active = false; };
  }, [patternsRequested, patternsKey, from, to, bucketMs, analysisDays, execute, noScanLimit]);

  const exportPdf = () => {
    const ready = mode === "patterns" ? currentPatterns && !patternsLoading : currentResult && !loading;
    if (!ready || !reportRef.current) {
      window.alert("The Deep Dive report is not ready for export.");
      return;
    }
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      window.alert("Unable to open the PDF report. Please allow pop-ups and try again.");
      return;
    }
    const doc = printWindow.document;
    doc.title = mode === "patterns" ? "Deep Dive - All-Bucket Patterns" : `Deep Dive - ${candidate.metric.label}`;
    const style = doc.createElement("style");
    style.textContent = `
      body { font: 26px 'Segoe UI', system-ui, sans-serif; color: #172033; margin: 28px; }
      h1 { font-size: 44px; margin: 0 0 5px; }
      .meta { color: #4b5563; margin: 5px 0; }
      .report { display: block !important; overflow: visible !important; max-height: none !important; }
      .report * { color: #172033 !important; background: transparent !important; opacity: 1 !important; }
      .report > div { margin: 14px 0; border: 1px solid #d5dce7; }
      .report svg { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
      .report figure { break-inside: avoid; }
      .report button { display: none; }
      @page { margin: 1cm; }
      @media print { body { margin: 0; } }
    `;
    doc.head.appendChild(style);
    const title = doc.createElement("h1");
    title.textContent = "Deep Dive";
    doc.body.appendChild(title);
    const addMeta = (text: string) => {
      const line = doc.createElement("p");
      line.className = "meta";
      line.textContent = text;
      doc.body.appendChild(line);
    };
    if (mode === "patterns" && currentPatterns) {
      addMeta("All-Bucket Patterns · Persona-wide");
      addMeta(`History: ${new Date(currentPatterns.startMs).toLocaleString()} – ${new Date(currentPatterns.endMs).toLocaleString()} · ${bucketMs / 60000}-minute buckets · Risk ≥ ${riskZ}σ · Lookback: ${lookback} buckets`);
    } else if (currentResult) {
      addMeta(`${candidate.metric.label} · ${currentResult.target?.label ?? "Persona-wide"} · Bucket ${candidate.bucketIndex + 1}`);
      addMeta(`History: ${new Date(currentResult.startMs).toLocaleString()} – ${new Date(currentResult.endMs).toLocaleString()} · ${bucketMs / 60000}-minute buckets · Risk ≥ ${riskZ}σ · Lookback: ${lookback} buckets`);
    }
    addMeta(`Generated ${new Date().toLocaleString()}`);
    const report = doc.importNode(reportRef.current, true);
    report.className = "report";
    report.querySelectorAll("details").forEach(details => { details.open = true; });
    doc.body.appendChild(report);
    setTimeout(() => printWindow.print(), 400);
  };

  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 100020, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: 18 }}>
      <PopupWindow style={{ background: "#14182e", border: "1px solid rgba(69,137,255,0.35)", borderRadius: 12, color: "#e8eeff", width: 1600, maxWidth: "95vw", maxHeight: "90vh", boxSizing: "border-box", overflowY: "auto", display: "flex", flexDirection: "column", padding: 20, fontSize: 24 }}>
        <div data-popup-drag-handle style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <div><strong style={{ fontSize: 34 }}>Deep Dive</strong><div style={{ fontSize: 24, opacity: 0.6 }}>{mode === "patterns" ? "All-Bucket Patterns · persona-wide" : <>{candidate?.metric.label ?? "No spike selected"}{currentResult?.target ? ` · ${currentResult.target.label}` : " · persona-wide"}</>}</div>{configurableAnalysis && <AnalysisWindowControl days={chosenDays} onChange={setChosenDays} />}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <button type="button" onClick={exportPdf} disabled={mode === "patterns" ? patternsLoading || !currentPatterns : loading || !currentResult} title="Open a printable Deep Dive report" aria-label="Export Deep Dive as PDF" style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 6, color: "#7ab4ff", padding: "4px 10px", cursor: (mode === "patterns" ? patternsLoading || !currentPatterns : loading || !currentResult) ? "not-allowed" : "pointer", opacity: (mode === "patterns" ? patternsLoading || !currentPatterns : loading || !currentResult) ? 0.5 : 1, fontSize: 24, fontWeight: 600 }}>📄 PDF</button>
            <PopupCloseButton onClick={onClose} style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", fontSize: 40 }}>×</PopupCloseButton>
          </div>
        </div>
        {(candidates.length > 1 || (showAllBucketPatterns && candidates.length > 0)) && <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>{candidates.map((item, index) => (
          <button key={`${item.bucketIndex}:${item.metric.label}`} onClick={() => { setSelected(index); setMode("spike"); }} style={{ background: mode === "spike" && index === selectedIndex ? "#315795" : "#232b42", border: 0, borderRadius: 5, color: "#fff", padding: "5px 8px", cursor: "pointer", fontSize: "inherit" }}>
            Spike {index + 1}: {item.metric.label} · bucket {item.bucketIndex + 1}
          </button>
        ))}</div>}
        {showAllBucketPatterns && <div style={{ marginBottom: 12 }}>
          <button type="button" aria-pressed={mode === "patterns"} onClick={() => { setPatternsRequested(true); setMode("patterns"); }} style={{ background: mode === "patterns" ? "#315795" : "#232b42", border: 0, borderRadius: 5, color: "#fff", padding: "5px 8px", cursor: "pointer", fontSize: "inherit" }}>All-Bucket Patterns</button>
        </div>}
        <div ref={reportRef} style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, minHeight: 0, fontSize: 24 }}>
          {(mode === "spike" ? loading : patternsLoading || (!currentPatterns && !patternsError)) && <div role="status" style={{ textAlign: "center", padding: "32px 24px" }}>
            <svg width={96} height={96} viewBox="0 0 96 96" style={{ display: "block", margin: "0 auto 20px" }}>
              {/* Concentric rings */}
              <circle cx={48} cy={48} r={44} fill="rgba(69,137,255,0.03)" stroke="rgba(69,137,255,0.2)" strokeWidth={0.75} strokeDasharray="4,3" />
              <circle cx={48} cy={48} r={30} fill="none" stroke="rgba(69,137,255,0.14)" strokeWidth={0.75} strokeDasharray="3,2" />
              <circle cx={48} cy={48} r={15} fill="none" stroke="rgba(69,137,255,0.1)" strokeWidth={0.75} />
              {/* Crosshairs */}
              <line x1={4} y1={48} x2={92} y2={48} stroke="rgba(69,137,255,0.08)" strokeWidth={0.75} />
              <line x1={48} y1={4} x2={48} y2={92} stroke="rgba(69,137,255,0.08)" strokeWidth={0.75} />
              {/* Rotating sweep arm */}
              <g style={{ transformOrigin: "48px 48px", animation: "dd-radar 2.4s linear infinite" }}>
                {/* 120° trailing glow (faint outer) */}
                <path d="M48,48 L48,4 A44,44 0 0,0 10,70 Z" fill="rgba(69,137,255,0.045)" />
                {/* 90° trailing fill (brighter inner) */}
                <path d="M48,48 L48,4 A44,44 0 0,0 4,48 Z" fill="rgba(69,137,255,0.09)" />
                {/* Leading edge line */}
                <line x1={48} y1={48} x2={48} y2={4} stroke="#4589FF" strokeWidth={2} opacity={0.9} />
                {/* Pink tip */}
                <circle cx={48} cy={4} r={3.5} fill="#FF3D9A" />
              </g>
              {/* Pulsing blips — simulating detected data points */}
              <circle cx={65} cy={20} r={3} fill="#FF3D9A" style={{ animation: "dd-blip 1.6s ease-in-out 0.2s infinite" }} />
              <circle cx={30} cy={60} r={2.5} fill="#4589FF" style={{ animation: "dd-blip 2s ease-in-out 0.75s infinite" }} />
              <circle cx={74} cy={56} r={3} fill="#FFF04D" style={{ animation: "dd-blip 1.8s ease-in-out 1.3s infinite" }} />
              <circle cx={24} cy={30} r={2} fill="#4589FF" style={{ animation: "dd-blip 2.3s ease-in-out 0.5s infinite" }} />
              <circle cx={58} cy={76} r={2} fill="#FF3D9A" style={{ animation: "dd-blip 1.9s ease-in-out 1.0s infinite" }} />
              {/* Center dot */}
              <circle cx={48} cy={48} r={3} fill="#4589FF" opacity={0.65} />
              <style>{`
                @keyframes dd-radar { to { transform: rotate(360deg); } }
                @keyframes dd-blip { 0%, 100% { opacity: 0.05; } 50% { opacity: 0.9; } }
              `}</style>
            </svg>
            <div>Analyzing {analysisDays ?? 30} days at {bucketMs / 60000}-minute resolution (parallelized queries). This may take a while.</div>
          </div>}
          {mode === "patterns" && patternsError && <div role="alert" style={{ color: "#F87171", ...card }}>All-Bucket Patterns failed: {patternsError}{patternsRetry && <button type="button" onClick={() => { setPatternsError(null); setPatternsRetry(false); setNoScanLimit(true); }} style={{ display: "block", marginTop: 8, padding: "4px 12px", fontSize: 20, background: "rgba(255,167,38,0.12)", border: "1px solid rgba(255,167,38,0.4)", borderRadius: 4, color: "#FFA726", cursor: "pointer", fontFamily: "inherit" }}>Retry without scan limit (may increase costs)</button>}</div>}
          {mode === "patterns" && currentPatterns && !patternsLoading && <>
            <AllBucketPatternsReport series={currentPatterns.series} errors={currentPatterns.errors} startMs={currentPatterns.startMs} endMs={currentPatterns.endMs} selectedFromMs={currentPatterns.selectedFromMs} selectedToMs={currentPatterns.selectedToMs} bucketMs={bucketMs} riskZ={riskZ} lookback={lookback} onInvestigationHistory={reportInvestigation} renderSaveWatchpoint={(primaryIndex, watchpoint) => <SaveWatchpointButton metrics={metrics} series={currentPatterns.series} primaryIndex={primaryIndex} watchpoint={watchpoint} threshold={riskZ} lookback={lookback} bucketMs={bucketMs} validationEndMs={currentPatterns.endMs} />} />
            <DimensionScanPanel metrics={metrics} endMs={currentPatterns.endMs} bucketMs={bucketMs} analysisDays={analysisDays ?? 30} riskZ={riskZ} lookback={lookback} />
          </>}
          {mode === "spike" && error && <div role="alert" style={{ color: "#F87171", ...card }}>Deep Dive failed: {error}{spikeRetry && <button type="button" onClick={() => { setError(null); setSpikeRetry(false); setNoScanLimit(true); }} style={{ display: "block", marginTop: 8, padding: "4px 12px", fontSize: 20, background: "rgba(255,167,38,0.12)", border: "1px solid rgba(255,167,38,0.4)", borderRadius: 4, color: "#FFA726", cursor: "pointer", fontFamily: "inherit" }}>Retry without scan limit (may increase costs)</button>}</div>}
          {mode === "spike" && currentResult && evidence && (() => { const result = currentResult; const lead = result.analysis.indicators[0]; const pair = result.analysis.pairs[0]; const watchpoint = evidence.watchpoint; return <>
            <div style={card}><strong>Scenario</strong><div>{candidate.metric.label} was elevated in {result.analysis.elevated} of {result.analysis.valid} valid buckets ({pct(result.analysis.elevated, result.analysis.valid)}) across {result.analysis.episodes} distinct episodes. Longest episode: {(result.analysis.longestEpisode * bucketMs / 60000).toFixed(1)} minutes; peak: {result.analysis.peakZ.toFixed(2)}σ.</div><SpikeTimeline events={result.analysis.timeline} startMs={result.startMs} bucketMs={bucketMs} /></div>
            <div style={card}><strong>Deep Dive Analysis</strong><div>{analysisDays ?? 30} days ending {new Date(result.endMs).toLocaleString()} · {bucketMs / 60000}-minute buckets · risk ≥ {riskZ}σ · {result.analysis.valid}/{Math.round((result.endMs - result.startMs) / bucketMs)} valid primary buckets</div><div style={{ opacity: 0.7 }}>Scores compare deterioration with each series' {analysisDays ?? 30}-day mean and standard deviation. Missing data is excluded; temporal association does not establish cause.</div></div>
            <div style={card}><strong>Evidence quality</strong>
              <div>{evidence.interval ? <>Estimated 95% daily-block bootstrap interval for the elevated bucket rate in well-covered days: {(evidence.interval.low * 100).toFixed(1)}–{(evidence.interval.high * 100).toFixed(1)}% ({evidence.interval.blocks} days). Days with less than 75% coverage are excluded from this interval.</> : <>Insufficient well-covered days or day-to-day variation to estimate a recurrence interval within the {analysisDays ?? 30}-day window.</>}</div>
              <div>Intervals summarize historical sampling uncertainty, not the probability of causation or a prediction guarantee. They assume the observed daily pattern is representative; trends and correlated days can weaken the estimate.</div>
              <div>Comparisons may involve multiple indicators and overlapping buckets. Check sample sizes and scope before acting.</div>
            </div>
            <div style={card}><strong>Episode explorer</strong>
              {evidence.episodes.length === 0 ? <div>No elevated episodes in available history.</div> : <>
                <div>Showing {showAllEpisodes ? evidence.episodes.length : Math.min(10, evidence.episodes.length)} of {evidence.episodes.length} episodes, sorted by peak severity; missing buckets split episodes. Times shown are bucket boundaries.</div>
                <ol style={{ paddingLeft: 22 }}>{(showAllEpisodes ? evidence.episodes : evidence.episodes.slice(0, 10)).map(episode => {
                  const episodeStart = result.startMs + episode.start * bucketMs;
                  const episodeEnd = result.startMs + episode.end * bucketMs;
                  const matches = result.context.problems.status === "available" ? overlappingProblems(result.context.problems.data, episodeStart, episodeEnd) : null;
                  return <li key={episode.start} style={{ marginBottom: 8 }}><details>
                    <summary style={{ cursor: "pointer" }}>{new Date(episodeStart).toLocaleString()} – {new Date(episodeEnd).toLocaleString()} · {((episode.end - episode.start) * bucketMs / 60000).toFixed(1)} min · peak {episode.peak.toFixed(2)}σ{matches ? ` · ${matches.length} matching retained problems` : " · problem overlap unknown"}</summary>
                    <div>Metric scope: {result.series.find(item => item.label === candidate.metric.label)?.scope}.</div>
                    {(episode.start === 0 || result.analysis.timeline[episode.start - 1] === null) && <div>The episode starts at the history boundary or after missing data; its true onset is unknown.</div>}
                    {matches ? matches.length ? <ul>{matches.map(problem => <li key={problem.id}>{problem.title} ({problem.id}) · {new Date(problem.startMs).toLocaleString()} – {problem.ongoing ? "ongoing at query time" : new Date(problem.endMs).toLocaleString()}</li>)}</ul> : <div>No matching retained problem. This does not establish that Dynatrace missed the episode.</div> : <div>{result.context.problems.status !== "available" && result.context.problems.reason}</div>}
                    {result.context.impact.status === "available" && result.context.impact.data.map(item => {
                      const exposure = countExposure(item, result.analysis.timeline, episode.start, episode.end);
                      return <div key={item.label}>{exposure.label}: {exposure.covered ? exposure.total.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "unavailable"} observed count · {exposure.covered}/{exposure.expected} episode buckets covered. Scope: {exposure.scope}.</div>;
                    })}
                    <div>Selected-bucket topology is not assumed to describe this historical episode.</div>
                  </details></li>;
                })}</ol>
                {evidence.episodes.length > 10 && <button type="button" onClick={() => setShowAllEpisodes(!showAllEpisodes)} style={{ background: "transparent", color: "#7ab4ff", border: "1px solid #4589ff", borderRadius: 4, padding: "3px 8px", cursor: "pointer", fontSize: "inherit" }}>{showAllEpisodes ? "Show top 10" : `Show all ${evidence.episodes.length} episodes`}</button>}
              </>}
              <div>{evidence.problemEpisodes === null ? "Problem overlap is unknown." : `${evidence.problemEpisodes}/${result.analysis.episodes} episodes overlap a matching retained problem on the selected entity.`}</div>
              <div>Problem search covers retained records from {new Date(result.startMs - 60 * 86400000).toLocaleDateString()} through query time, using the latest retained snapshot per problem and its affected-entity IDs. A problem opened before that search horizon, expired retention, permissions, or changing entity attribution can hide a match. Overlap is temporal, not proof of cause.</div>
              {result.context.problems.status !== "available" && <div role={result.context.problems.status === "error" ? "alert" : undefined}>Problem evidence {result.context.problems.status}: {result.context.problems.reason}</div>}
            </div>
            <div style={card}><strong>Entity and topology context</strong>
              <div>{result.target?.entityId ? `Selected entity ID: ${result.target.entityId} (${result.target.entityField ?? "type unknown"}).` : "No verified entity ID; configured rows and persona-wide signals are not treated as entity identities."}</div>
              {result.context.topology.status === "available" ? <>
                <div>{result.context.topology.data.length} direct relationships were returned for {new Date(result.context.topologyStartMs).toLocaleString()} – {new Date(result.context.topologyEndMs).toLocaleString()}. These are relationships observed during the selected bucket, not proof they existed throughout it or across all historical episodes.</div>
                {result.context.topology.data.length > 0 && <details><summary style={{ cursor: "pointer" }}>Show related entities and relationship directions</summary><ul>{result.context.topology.data.map((edge, index) => <li key={index}>{edge.name} ({edge.neighbor}) · {edge.source} → {edge.relationship} → {edge.target}</li>)}</ul></details>}
                <div>No returned relationship does not prove that entities are unrelated. Retention and supported edge types limit this view; related-entity metrics are not automatically included in the correlation.</div>
              </> : <div role={result.context.topology.status === "error" ? "alert" : undefined}>Topology {result.context.topology.status}: {result.context.topology.reason}</div>}
            </div>
            <div style={card}><strong>Measured exposure and operational impact</strong>
              <div>The primary metric was elevated for {(result.analysis.elevated * bucketMs / 60000).toLocaleString()} observed bucket-minutes. This is aggregate exposure, not a measured outage duration.</div>
              {result.context.impact.status === "available" ? <ul>{evidence.exposures.map(exposure => <li key={exposure.label}>{exposure.label}: <strong>{exposure.covered ? exposure.total.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "unavailable"}</strong> observed count during elevated primary buckets; {exposure.covered}/{exposure.expected} elevated buckets covered. Scope: {exposure.scope}.{exposure.covered < exposure.expected && " Partial coverage; missing counts are not treated as zero."}</li>)}</ul>
                : <div role={result.context.impact.status === "error" ? "alert" : undefined}>Measured counts {result.context.impact.status}: {result.context.impact.reason}</div>}
              {result.context.impact.status === "available" && result.context.impactErrors.length > 0 && <div role="alert">Some impact series were unavailable: {result.context.impactErrors.join("; ")}</div>}
              <div>Counts are measured within the same buckets, not necessarily caused by the spike. Service request volume represents requests exposed to elevated conditions, not failed requests or unique users. Failed-request counts are reported separately when available. Rate, latency, CPU, and memory signals are never converted into user counts or financial loss.</div>
            </div>
            <div style={card}><strong>Leading indicators for {candidate.metric.label}</strong><IndicatorChart title="Leading indicators versus baseline" indicators={result.analysis.indicators} /><Indicators indicators={result.analysis.indicators} bucketMs={bucketMs} /></div>
            <div style={card}><strong>Metric pairs</strong>
              <PairChart pairs={result.analysis.pairs} primaryLabel={candidate.metric.label} />
              {!result.analysis.currentAvailable ? <div>The selected bucket has no primary-metric history; same-bucket pairs cannot be determined.</div>
                : !result.analysis.currentElevated ? <div>The primary metric was not elevated in this bucket against its 30-day baseline; no same-bucket pairs qualify.</div>
                : result.analysis.pairs.length === 0 ? <div>No other available non-traffic metric was elevated in the selected bucket. Missing series cannot be ruled out.</div>
                  : result.analysis.pairs.map(pair => <div key={pair.label} style={{ marginTop: 8 }}>
                    <strong>{candidate.metric.label} + {pair.label}</strong>: {pair.count}/{pair.valid} comparable buckets ({pct(pair.count, pair.valid)}); {pair.count}/{pair.primaryCount} primary spikes ({pct(pair.count, pair.primaryCount)}).
                    <div style={{ marginTop: 5 }}>Leading indicators for this pair:</div><IndicatorChart title="Pair precursors versus baseline" indicators={pair.indicators} /><Indicators indicators={pair.indicators} bucketMs={bucketMs} />
                  </div>)}
              {(() => {
                const pairLabels = new Set(result.analysis.pairs.map(p => p.label));
                const strongLeads = result.analysis.indicators.filter(ind =>
                  !pairLabels.has(ind.label) &&
                  ind.count >= 3 &&
                  ind.count / ind.eligible >= 0.2 &&
                  (!ind.baselineEligible || ind.count / ind.eligible - ind.baselineCount / ind.baselineEligible >= 0.1)
                );
                if (!strongLeads.length) return null;
                return <>
                  <div style={{ marginTop: 14, fontWeight: 600, marginBottom: 4 }}>Historically leading metrics</div>
                  <div style={{ opacity: 0.7, marginBottom: 8 }}>These metrics precede {candidate.metric.label} spikes significantly more often than non-spike buckets. Association is by historical pattern, not same-bucket co-elevation.</div>
                  {strongLeads.map(ind => <div key={ind.label} style={{ marginTop: 8 }}>
                    <strong>{ind.label}</strong>: precedes {pct(ind.count, ind.eligible)} of eligible spike buckets vs {pct(ind.baselineCount, ind.baselineEligible)} baseline
                    {ind.baselineEligible ? ` (+${((ind.count / ind.eligible - ind.baselineCount / ind.baselineEligible) * 100).toFixed(1)} pp)` : ""}.
                    {" "}Median lead: {((ind.medianLeadBuckets ?? 0) * bucketMs / 60000).toFixed(1)} min.
                    {" "}Episode-onset support: {pct(ind.episodeCount, ind.episodeEligible)}.
                  </div>)}
                </>;
              })()}
            </div>
            <div style={card}><strong>Held-out watchpoint evaluation</strong>
              {watchpoint ? <>
                <div>{watchpoint.label} was selected using the first two-thirds of history. In the later third, {watchpoint.hits}/{watchpoint.alarms} alerts were followed by a primary spike ({pct(watchpoint.hits, watchpoint.alarms)} precision); {watchpoint.hits}/{watchpoint.spikes} spike windows had an alert ({pct(watchpoint.hits, watchpoint.spikes)} recall). Lift: {watchpoint.lift.toFixed(2)}×; alerts without a subsequent spike: {pct(watchpoint.alarms - watchpoint.hits, watchpoint.alarms)}.</div>
                <div>Evaluation used {watchpoint.total} valid, non-overlapping windows, each beginning with a non-elevated primary bucket and ending {lookback} buckets later. Both metrics are scored using a fixed baseline fitted to the earlier training period. Counts describe windows, not distinct episodes. Signal scope: {result.series.find(item => item.label === watchpoint.label)?.scope}.</div>
                <div>{watchpoint.interval ? <>In {watchpoint.interval.days} sufficiently covered holdout days, the 95% daily-block bootstrap interval for the spike rate following an alert is {(watchpoint.interval.precisionLow * 100).toFixed(1)}–{(watchpoint.interval.precisionHigh * 100).toFixed(1)}%; the difference versus windows without an alert is {(watchpoint.interval.differenceLow * 100).toFixed(1)} to {(watchpoint.interval.differenceHigh * 100).toFixed(1)} percentage points. The interval excludes days with insufficient coverage and assumes representative, approximately independent days.</> : <>Insufficient covered holdout days or variation to estimate a confidence interval for the relationship.</>}</div>
                <div>The primary metric and entity may have been selected using the later period, so the test is not independent of target selection. Consider evaluating {watchpoint.label} at ≥ {riskZ}σ with a {lookback}-bucket horizon on new data. This is not an alert, a causal finding, or a prediction guarantee.</div>
                <SaveWatchpointButton metrics={metrics} series={result.series} primaryIndex={result.series.findIndex(item => item.label === candidate.metric.label)} watchpoint={watchpoint} target={result.target} threshold={riskZ} lookback={lookback} bucketMs={bucketMs} validationEndMs={result.endMs} />
              </> : <div>Insufficient evidence for a held-out watchpoint, or no candidate retained a lift above 1 in the later test period. No alert recommendation is available.</div>}
            </div>
            <div style={card}><strong>Coverage and scope</strong><div>Signals may combine entity-specific, configured-row and persona-wide series; persona-wide signals are not evidence that the selected entity caused them. Topology describes only the selected bucket where available, not historical causation.</div><div>{result.series.map(item => `${item.label}: ${item.scope}, ${item.values.filter(value => value !== null).length}/${item.values.length} buckets${item.values[result.currentIndex] == null ? ", selected bucket unavailable" : ""}`).join(" · ")}</div>{result.errors.length > 0 && <div role="alert" style={{ color: "#FBBF24", marginTop: 6 }}>Unavailable series: {result.errors.join(" · ")}</div>}<div>Measured affected-user and business impact is not inferred from aggregate counts.</div></div>
            <div style={card}><strong>Executive Summary</strong>
              <div>{candidate.metric.label} was elevated in {pct(result.analysis.elevated, result.analysis.valid)} of valid buckets, across {result.analysis.episodes} episodes. The longest lasted {(result.analysis.longestEpisode * bucketMs / 60000).toFixed(1)} minutes.</div>
              <div>{evidence.interval ? `The estimated 95% confidence interval for the elevated-bucket rate in ${evidence.interval.blocks} well-covered daily blocks is ${(evidence.interval.low * 100).toFixed(1)}–${(evidence.interval.high * 100).toFixed(1)}%. This describes recurrence uncertainty, not the probability of cause.` : "A reliable recurrence confidence interval could not be estimated from the available daily coverage and variation."}</div>
              <div>{lead ? `${lead.label} appeared before ${pct(lead.count, lead.eligible)} of eligible spike buckets, compared with ${pct(lead.baselineCount, lead.baselineEligible)} of eligible non-spike buckets. It also preceded ${lead.episodeCount}/${lead.episodeEligible} eligible episode starts. This is an association, not proof of cause.` : "No leading indicator was found with sufficient comparable history."}</div>
              <div>{pair ? `${candidate.metric.label} and ${pair.label} were elevated together in ${pair.count} of ${pair.valid} comparable buckets; this is the most frequent qualifying pair.` : "No metric pair was established for the selected bucket."}</div>
              {pair && <div>{pair.indicators.length ? `For that pair, ${pair.indicators[0].label} preceded ${pct(pair.indicators[0].count, pair.indicators[0].eligible)} of eligible joint-spike buckets, compared with ${pct(pair.indicators[0].baselineCount, pair.indicators[0].baselineEligible)} of eligible non-pair buckets.` : "No leading indicator was found for that pair with sufficient comparable history."}</div>}
              <div>{evidence.problemEpisodes === null ? "We cannot determine whether these episodes overlap known problems." : `${evidence.problemEpisodes} of ${result.analysis.episodes} episodes overlap a matching retained problem; the remaining episodes have no match in the retained search results, not proof of a detection gap.`}</div>
              <div>{evidence.exposures.length ? evidence.exposures.map(exposure => `${exposure.label}: ${exposure.covered ? exposure.total.toLocaleString(undefined, { maximumFractionDigits: 2 }) : "unavailable"} observed count in ${exposure.covered}/${exposure.expected} elevated buckets`).join("; ") + ". These counts quantify coincident exposure, not additional damage caused by the spike." : "Measured count-based impact is unavailable for this scope. Elevated minutes alone do not quantify affected users or business loss."}</div>
              {result.context.impactErrors.length > 0 && <div>Some impact queries failed; the available counts do not represent every impact capability.</div>}
              <div>{result.context.topology.status === "available" ? `${result.context.topology.data.length} direct relationships were found during the selected bucket; historical episode relationships are not established.` : "Topology relationships could not be verified for the selected bucket."}</div>
              <div>{watchpoint ? `${watchpoint.label} was associated with later spikes in ${pct(watchpoint.hits, watchpoint.alarms)} of its held-out alert windows; results are not a guarantee.` : "There is not enough validated evidence to recommend a watchpoint."} Review coverage and scope before interpreting the findings.</div>
              <div>{watchpoint?.interval ? `For ${watchpoint.label}, the 95% confidence interval for the subsequent spike rate is ${(watchpoint.interval.precisionLow * 100).toFixed(1)}–${(watchpoint.interval.precisionHigh * 100).toFixed(1)}% across sufficiently covered holdout days. The estimated difference from windows without an alert is ${(watchpoint.interval.differenceLow * 100).toFixed(1)} to ${(watchpoint.interval.differenceHigh * 100).toFixed(1)} percentage points. This does not establish cause.` : "A 95% confidence interval for a predictive relationship is unavailable."}</div>
            </div>
            <div style={{ ...card, borderLeft: "3px solid #4589FF" }}><strong>Recommended Next Step</strong><div>{result.analysis.indicators.length ? `Investigate ${result.analysis.indicators[0].label} before recurring ${candidate.metric.label} spikes, then verify the relationship against traces, changes and measured impact.` : `Review the recurring ${candidate.metric.label} episodes and correlate them with changes and measured impact supported by this persona.`}</div><div>{evidence.problemEpisodes !== null && evidence.problemEpisodes < result.analysis.episodes ? "Start with severe episodes without a matching retained problem, checking retention and entity attribution before considering a detection gap." : "Expand severe episodes to compare measured exposure with any matching retained problems."}</div></div>
          </>; })()}
        </div>
      </PopupWindow>
    </div>, document.body,
  );
}
