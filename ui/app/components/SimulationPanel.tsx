import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { compareSimulationPeriods, simulateTraffic } from "../simulationAnalysis";
import { automaticTraffic, fetchSimulationHistory } from "./SimulationData";
import { useDetailQuery } from "./SegmentQueryContext";
import type { SimulationContext, SimulationHistory } from "./SimulationData";
import { PopupCloseButton, PopupWindow } from "./PopupWindow";
import { formatQueryError, isScanLimitError } from "./HistoryChunkRetry";
import { withNoScanLimit } from "./DqlDrillData";
import { LoadingSpinner } from "./LoadingSpinner";

const card: React.CSSProperties = { background: "rgba(255,255,255,0.045)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 9, padding: 14 };
const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
const tickFormat = new Intl.NumberFormat(undefined, { notation: "compact", maximumSignificantDigits: 3 });
const tickText = (n: number) => n !== 0 && (Math.abs(n) >= 1e15 || Math.abs(n) < 0.001) ? n.toExponential(2) : tickFormat.format(n);

export function SimulationPanel({ context, onClose }: { context: SimulationContext; onClose: () => void }) {
  const execute = useDetailQuery();
  const [noScanLimit, setNoScanLimit] = useState(false);
  const [scanLimitHit, setScanLimitHit] = useState(false);
  const [history, setHistory] = useState<SimulationHistory | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [changeInput, setChangeInput] = useState("0");
  const [historyDays, setHistoryDays] = useState<30 | 60 | 90>(30);
  const [forceSimulate, setForceSimulate] = useState(false);
  const request = useRef(0);
  const reportRef = useRef<HTMLDivElement>(null);
  const rate = /(?:error|failure|crash).*rate/i.test(context.metric.label)
    || (context.metric.type === "ratio" && /failure|error/i.test(context.metric.metricKey));
  const maximum = rate || /conversion.*rate/i.test(context.metric.label) || (context.metric.displayUnit === "pct" && /^dt\.host\.(cpu|memory)\./.test(context.metric.metricKey)) ? 100 : undefined;
  const change = Number(changeInput);
  const maxTraffic = history ? Math.max(0, ...history.traffic.filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0)) : 0;
  const validChange = changeInput.trim() !== "" && Number.isFinite(change) && change >= -100 && Number.isFinite(maxTraffic * (1 + change / 100));
  const result = useMemo(() => history && validChange ? simulateTraffic(history.traffic, history.values, change, rate, maximum, { force: forceSimulate }) : null, [history, validChange, change, rate, maximum, forceSimulate]);
  const periods = useMemo(() => history ? compareSimulationPeriods(history.traffic, history.values, maximum) : null, [history, maximum]);

  useEffect(() => {
    const requests = request;
    const requestId = ++requests.current;
    if (automaticTraffic(context)) {
      setLoading(true);
      setHistory(null);
      setError("");
      setScanLimitHit(false);
      setForceSimulate(false);
      const executor = noScanLimit ? withNoScanLimit(execute) : execute;
      fetchSimulationHistory(context, historyDays, undefined, () => requests.current === requestId, executor).then(data => { if (requests.current === requestId) setHistory(data); })
        .catch(reason => {
          if (requests.current === requestId) {
            setError(formatQueryError(reason));
            if (isScanLimitError(reason) && !noScanLimit) setScanLimitHit(true);
          }
        })
        .finally(() => { if (requests.current === requestId) setLoading(false); });
    }
    return () => { requests.current++; };
  }, [context, historyDays, execute, noScanLimit]);

  const denominatorMatches = result && (
    (context.metric.type === "ratio" && context.metric.denominatorKey === "dt.service.request.count" && history?.trafficLabel === "Service requests per hour")
    || (context.mobileSession && /^(Error Rate|Crash Rate)$/.test(context.metric.label) && history?.trafficLabel === "Mobile session starts per hour")
  );
  const points = result?.points ?? [];
  const maxX = Math.max(1, ...points.map(p => p.traffic), result?.estimate != null ? result.scenarioTraffic : 0);
  const maxY = Math.max(1, ...points.map(p => p.value), result?.estimate ?? 0);
  const x = (n: number) => 120 + Math.min(maxX, Math.max(0, n)) / maxX * 415;
  const y = (n: number) => 205 - Math.min(maxY, Math.max(0, n)) / maxY * 165;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const metricHours = history?.values.filter(value => typeof value === "number" && Number.isFinite(value)).length ?? 0;
  const trafficHours = history?.traffic.filter(value => typeof value === "number" && Number.isFinite(value)).length ?? 0;
  const text = (value: number | null | undefined) => value == null ? "Unavailable" : `${history?.unit === "/active session-min" ? new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4, useGrouping: false }).format(value) : fmt(value)}${history?.unit ?? ""}`;
  const { warningThreshold, criticalThreshold } = context.metric;
  const comparableThresholds = warningThreshold !== undefined && criticalThreshold !== undefined && warningThreshold !== criticalThreshold
    && (context.metric.aggregation === "avg" || context.metric.type === "ratio" || context.metric.thresholdBucketHours === 1);
  const severity = (value: number) => {
    if (warningThreshold === undefined || criticalThreshold === undefined) return "unrated";
    const inverted = warningThreshold > criticalThreshold;
    return (inverted ? value <= criticalThreshold : value >= criticalThreshold) ? "critical"
      : (inverted ? value <= warningThreshold : value >= warningThreshold) ? "warning" : "normal";
  };
  const exportPdf = () => {
    if (!reportRef.current || !history || !result || loading) return;
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      window.alert("Unable to open the PDF report. Please allow pop-ups and try again.");
      return;
    }
    const doc = printWindow.document;
    doc.title = `Simulate - ${context.target.label}`;
    const style = doc.createElement("style");
    style.textContent = `
      body { font: 12px 'Segoe UI', system-ui, sans-serif; color: #172033; margin: 24px; }
      h1 { font-size: 24px; margin: 0 0 6px; }
      .meta { color: #4b5563; margin: 4px 0; overflow-wrap: anywhere; }
      .report { display: block !important; }
      .report * { color: #172033 !important; }
      .report > div { margin: 10px 0; }
      .report svg { max-width: 100% !important; height: auto !important; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
      .report svg text { fill: #172033; }
      .report [data-series="observed"] { color: #2563eb !important; }
      .report [data-series="scenario"] { color: #b45309 !important; }
      @page { margin: 1cm; }
      @media print { body { margin: 0; } }
    `;
    doc.head.appendChild(style);
    const title = doc.createElement("h1");
    title.textContent = "Simulate traffic impact";
    doc.body.appendChild(title);
    for (const text of [
      `${context.metric.label} · ${context.target.label}`,
      `Traffic change: ${fmt(change)}% · Simulation history: last ${historyDays} days`,
      `Traffic signal: ${history.trafficLabel}`,
      `Generated ${new Date().toLocaleString()}`,
    ]) {
      const line = doc.createElement("p");
      line.className = "meta";
      line.textContent = text;
      doc.body.appendChild(line);
    }
    const report = doc.importNode(reportRef.current, true);
    report.className = "report";
    doc.body.appendChild(report);
    setTimeout(() => printWindow.print(), 400);
  };

  return createPortal(<div style={{ position: "fixed", inset: 0, zIndex: 100020, background: "rgba(0,0,0,.7)", display: "flex", alignItems: "center", justifyContent: "center" }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <style>{`.iq-simulation-range { appearance: none; -webkit-appearance: none; height: 6px; border-radius: 4px; background: #536078; }
      .iq-simulation-range::-webkit-slider-thumb { appearance: none; -webkit-appearance: none; width: 16px; height: 16px; border-radius: 50%; background: #a78bfa; cursor: pointer; }
      .iq-simulation-range::-moz-range-thumb { width: 16px; height: 16px; box-sizing: border-box; border: 0; border-radius: 50%; background: #a78bfa; cursor: pointer; }
      .iq-simulation-spinner { width: 42px; height: 42px; border: 4px solid rgba(167,139,250,.25); border-top-color: #b7a4ff; border-radius: 50%; animation: iq-simulation-spin .9s linear infinite; }
      @keyframes iq-simulation-spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) { .iq-simulation-spinner { animation-duration: 2s; } }`}</style>
    <PopupWindow aria-label={`Simulate ${context.metric.label}`} style={{ width: 1000, maxWidth: "95vw", maxHeight: "90vh", overflow: "auto", background: "#151a25", border: "1px solid #48536c", borderRadius: 12, color: "#e5edfc", boxShadow: "0 25px 80px #000" }}>
      <header data-popup-drag-handle style={{ padding: "16px 20px", display: "flex", justifyContent: "space-between", borderBottom: "1px solid #343d50" }}>
        <div>
          <div style={{ fontSize: 18, fontWeight: 700, color: "#b7a4ff" }}>Simulate traffic impact</div>
          <div style={{ fontSize: 14, color: "#c4b5fd", marginTop: 2, fontWeight: 600 }}>{context.metric.label}</div>
          <div style={{ fontSize: 11, color: "#a9bad4", marginTop: 1 }}>{context.target.label}</div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button type="button" onClick={exportPdf} disabled={loading || !history || !result} aria-label="Export Simulate as PDF" title="Open a printable Simulate report" style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 6, color: "#7ab4ff", padding: "4px 10px", cursor: loading || !history || !result ? "not-allowed" : "pointer", opacity: loading || !history || !result ? 0.5 : 1, fontSize: 12, fontWeight: 600 }}>📄 PDF</button>
          <PopupCloseButton onClick={onClose} style={{ background: "none", border: 0, color: "#cbd5e1", fontSize: 20, cursor: "pointer" }}>×</PopupCloseButton>
        </div>
      </header>
      <div style={{ padding: 20, display: "grid", gap: 14, fontSize: 13, lineHeight: 1.5 }}>
        <div style={card}>
          <label htmlFor="simulation-history-days"><strong>Simulation history </strong></label>
          <select id="simulation-history-days" value={historyDays} onChange={event => setHistoryDays(event.target.value === "90" ? 90 : event.target.value === "60" ? 60 : 30)} style={{ background: "#10141d", color: "#e5edfc", padding: 6, border: "1px solid #536078", borderRadius: 5 }}>
            <option value={30}>Last 30 days</option><option value={60}>Last 60 days</option><option value={90}>Last 90 days</option>
          </select>
          <div style={{ color: "#a9bad4", fontSize: 11, marginTop: 5 }}>History ends at the latest complete hour, independent of the dashboard timeframe and selected bucket. Even for an older row, this simulates the recent environment, not that historical moment. Longer queries may take more time and scan more data; retention can limit available history.</div>
        </div>
        <div style={{ ...card, borderColor: "rgba(167,139,250,.4)" }}>
          <label htmlFor="simulation-amount"><strong>Traffic change (%)</strong></label>{" "}
          <input id="simulation-amount" type="number" min={-100} step="any" value={changeInput} onChange={event => setChangeInput(event.target.value)} style={{ width: 110, background: "#10141d", border: "1px solid #536078", borderRadius: 5, color: "#fff", padding: "5px 8px" }} />
          <div style={{ padding: "0 8px" }}>
            <input id="simulation-change" className="iq-simulation-range" aria-label="Traffic change slider" type="range" min={-100} max={300} step={5} value={validChange ? Math.min(300, change) : 0} onChange={event => setChangeInput(event.target.value)} style={{ display: "block", width: "100%", margin: "14px 0 0", padding: 0 }} />
            <div style={{ position: "relative", height: 20, margin: "5px 8px 0", color: "#9aaac3", fontSize: 11 }}>
              <span style={{ position: "absolute", left: 0, transform: "translateX(-50%)" }}>-100%</span><span style={{ position: "absolute", left: "25%", transform: "translateX(-50%)" }}>0%</span><span style={{ position: "absolute", right: 0, transform: "translateX(50%)" }}>+300%</span>
            </div>
          </div>
          <div style={{ color: "#a9bad4", fontSize: 11 }}>Enter a value above +300% for larger scenarios; -100% means zero traffic.</div>
          {!validChange && <div role="alert" style={{ color: "#fca5a5" }}>Enter a finite traffic change of at least -100% that can be calculated.</div>}
        </div>
        <div style={card}>
          <strong>Traffic signal:</strong> {history?.trafficLabel ?? automaticTraffic(context) ?? "Not configured"}
        </div>
        {loading && <div role="status" aria-live="polite" style={{ ...card, minHeight: 150, borderColor: "rgba(167,139,250,.5)" }}>
          <LoadingSpinner
            message={<><strong style={{ color: "#e5dcff", display: "block", marginBottom: 6 }}>Loading aligned hourly history…</strong><span style={{ color: "#a9bad4" }}>Loading metric and traffic history in bounded chunks. Scan-limited chunks are retried in smaller windows; larger histories may take longer.</span></>}
          />
        </div>}
        {error && <div role="alert" style={{ color: "#fca5a5" }}>{error}{scanLimitHit && <button type="button" onClick={() => { setError(""); setScanLimitHit(false); setNoScanLimit(true); }} style={{ display: "block", marginTop: 8, padding: "4px 12px", fontSize: 12, background: "rgba(255,167,38,0.12)", border: "1px solid rgba(255,167,38,0.4)", borderRadius: 4, color: "#FFA726", cursor: "pointer", fontFamily: "inherit" }}>Retry without scan limit (may increase costs)</button>}</div>}
        {history && result && <div ref={reportRef} style={{ display: "grid", gap: 14 }}>
          {forceSimulate && result.estimate !== null && (
            <div role="alert" style={{ padding: "8px 12px", background: "rgba(251,191,36,0.1)", border: "1px solid rgba(251,191,36,0.4)", borderRadius: 7, fontSize: 12, color: "#fbbf24", display: "flex", alignItems: "center", gap: 8 }}>
              <span>⚠</span>
              <span><strong>Limited coverage</strong> — {result.points.length} of {history.traffic.length} paired hours ({Math.round(result.coverage * 100)}%). Results are directional only and less reliable than a full dataset. Use with caution.</span>
            </div>
          )}
          {(() => {
            // PCC color: 0=green (no correlation=healthy), 1=red (strong correlation=scalability risk)
            const pcc = result.pcc;
            const pccColor = pcc === null ? "rgba(255,255,255,0.5)"
              : pcc >= 0.70 ? "#ef4444"
              : pcc >= 0.50 ? "#f97316"
              : pcc >= 0.30 ? "#fbbf24"
              : "#10b981";
            const pccBorder = pcc === null ? "rgba(255,255,255,0.08)"
              : pcc >= 0.70 ? "rgba(239,68,68,0.45)"
              : pcc >= 0.50 ? "rgba(249,115,22,0.45)"
              : pcc >= 0.30 ? "rgba(251,191,36,0.4)"
              : "rgba(16,185,129,0.4)";
            const pccLabel = pcc === null ? "" : pcc >= 0.70 ? " — strong (scalability risk)" : pcc >= 0.50 ? " — moderate" : pcc >= 0.30 ? " — weak" : " — none (healthy)";
            const coveragePct = result.coverage * 100;
            const coverageColor = coveragePct >= 80 ? "rgba(255,255,255,0.85)" : coveragePct >= 60 ? "#fbbf24" : "#f97316";
            return (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10 }}>
                <div style={card}><div style={{ color: "#a9bad4" }}>Observed average</div><strong style={{ fontSize: 21, color: "#60a5fa" }}>{text(points.length ? result.baselineValue : null)}</strong></div>
                <div style={{ ...card, ...(result.estimate === null ? { borderColor: "rgba(251,191,36,.55)" } : result.linearFallback ? { borderColor: "rgba(251,191,36,.55)" } : {}) }}>
                  <div style={{ color: "#a9bad4" }}>Scenario metric{result.linearFallback ? " (linear est.)" : ""}</div>
                  <strong style={{ fontSize: 21, color: result.estimate === null ? "#ef4444" : result.linearFallback ? "#fbbf24" : "#c4b5fd" }}>{result.estimate === null ? "Unavailable" : text(result.estimate)}</strong>
                  {result.estimate === null && result.reason && <div role="status" style={{ color: "#fbbf24", fontSize: 12, marginTop: 6 }}><strong>Why:</strong> {result.reason}</div>}
                  {result.estimate === null && result.reason?.startsWith("Insufficient aligned history") && !forceSimulate && (
                    <button type="button" onClick={() => setForceSimulate(true)} style={{ marginTop: 10, padding: "5px 12px", background: "rgba(251,191,36,0.12)", border: "1px solid rgba(251,191,36,0.4)", borderRadius: 6, color: "#fbbf24", fontSize: 11, cursor: "pointer", display: "block" }}>
                      Run anyway with {result.points.length} available hours
                    </button>
                  )}
                  {result.linearFallback && <div role="status" style={{ color: "#fbbf24", fontSize: 11, marginTop: 6 }}>Linear estimate — directional only. Model validation did not pass.</div>}
                </div>
                <div style={card}><div style={{ color: "#a9bad4" }}>Traffic per hour</div><strong>{points.length ? `${fmt(result.baselineTraffic)} → ${fmt(result.scenarioTraffic)}` : "Unavailable"}</strong></div>
                <div style={{ ...card, borderColor: pccBorder }}>
                  <div style={{ color: "#a9bad4" }}>PCC · paired coverage</div>
                  <strong style={{ color: pccColor }}>{pcc === null ? "Unavailable" : pcc.toFixed(2)}</strong>
                  {pcc !== null && <span style={{ fontSize: 11, color: pccColor, opacity: 0.85 }}>{pccLabel}</span>}
                  <div style={{ marginTop: 4, fontSize: 12 }}>
                    <span style={{ color: coverageColor }}>{fmt(coveragePct)}%</span>
                    <span style={{ color: "rgba(255,255,255,0.4)", fontSize: 11 }}> ({points.length}/{history.traffic.length} paired hrs)</span>
                  </div>
                </div>
              </div>
            );
          })()}
          {points.length > 0 && (() => {
            // Binned trend line: divide traffic range into bins, compute median per bin
            const NUM_BINS = Math.min(15, Math.max(5, Math.floor(points.length / 15)));
            const binWidth = maxX / NUM_BINS;
            const med = (arr: number[]) => { const s = [...arr].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
            const trendPts = Array.from({ length: NUM_BINS }, (_, i) => {
              const vals = points.filter(p => p.traffic >= i * binWidth && p.traffic < (i + 1) * binWidth).map(p => p.value);
              return vals.length ? { tx: (i + 0.5) * binWidth, ty: med(vals) } : null;
            }).filter((b): b is { tx: number; ty: number } => b !== null);
            const trendPath = trendPts.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.tx).toFixed(1)},${y(p.ty).toFixed(1)}`).join(" ");
            const scenarioColor = result.linearFallback ? "#fbbf24" : "#fbbf24";
            return (
              <div style={card}><strong>Historical traffic vs. {context.metric.label}</strong>
                <svg viewBox="0 0 570 260" role="img" aria-label={`Historical traffic and ${context.metric.label} with binned trend line and scenario estimate`} style={{ width: "100%", maxHeight: 290, display: "block" }}>
                  {/* Y-axis label — horizontal, vertically centered left of chart */}
                  <text x="5" y="123" textAnchor="start" fill="#60a5fa" fontSize="10" fontWeight="600">
                    {`Y: ${context.metric.label.length > 13 ? context.metric.label.slice(0, 11) + "…" : context.metric.label} ↑`}
                  </text>
                  <g aria-label="Traffic axis">
                    {ticks.map(tick => <g key={tick}>
                      <line x1={x(maxX * tick)} y1="40" x2={x(maxX * tick)} y2="205" stroke="#344157" />
                      <text x={x(maxX * tick)} y="221" textAnchor="middle" fill="#cbd5e1" fontSize="10">{tickText(maxX * tick)}</text>
                    </g>)}
                  </g>
                  <g aria-label="Metric axis">
                    {ticks.map(tick => <g key={tick}>
                      <line x1="120" y1={y(maxY * tick)} x2="535" y2={y(maxY * tick)} stroke="#344157" />
                      <text x="113" y={y(maxY * tick) + 3} textAnchor="end" fill="#cbd5e1" fontSize="10">{tickText(maxY * tick)}</text>
                    </g>)}
                  </g>
                  <line x1="120" y1="205" x2="535" y2="205" stroke="#71819b" /><line x1="120" y1="40" x2="120" y2="205" stroke="#71819b" />
                  {points.map((point, index) => <circle key={index} cx={x(point.traffic)} cy={y(point.value)} r="2" fill="#60a5fa" opacity=".25"><title>{`Traffic ${fmt(point.traffic)}, ${context.metric.label} ${fmt(point.value)}`}</title></circle>)}
                  {trendPath && <path d={trendPath} fill="none" stroke="#60a5fa" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />}
                  {result.estimate !== null && <line x1={x(result.baselineTraffic)} y1={y(result.baselineValue)} x2={x(result.scenarioTraffic)} y2={y(result.estimate)} stroke={scenarioColor} strokeDasharray="4 4" />}
                  <circle cx={x(result.baselineTraffic)} cy={y(result.baselineValue)} r="5" fill="#60a5fa" stroke="#fff"><title>Observed paired-hour average</title></circle>
                  {result.estimate !== null && <circle cx={x(result.scenarioTraffic)} cy={y(result.estimate)} r="6" fill={scenarioColor} stroke="#fff"><title>Scenario estimate</title></circle>}
                  <text x="327" y="243" textAnchor="middle" fill="#a9bad4" fontSize="11">{history.trafficLabel} →</text>
                </svg>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 18px", color: "#cbd5e1", fontSize: 12 }}>
                  <span><strong style={{ color: "#60a5fa" }}>Y-axis:</strong> {context.metric.label}</span>
                  <span><strong style={{ color: "#a9bad4" }}>X-axis:</strong> {history.trafficLabel}</span>
                  <span><span style={{ color: "#60a5fa", opacity: 0.4 }}>●</span> Each dot = 1 hour</span>
                  <span><span style={{ color: "#60a5fa" }}>—</span> Trend (median/band)</span>
                  <span><span style={{ color: "#60a5fa" }}>◉</span> Observed avg</span>
                  {result.estimate !== null && <span><span style={{ color: scenarioColor }}>●</span> Scenario{result.linearFallback ? " (linear est.)" : ""}</span>}
                </div>
                <div style={{ color: "#cbd5e1", fontSize: 12, marginTop: 6 }}>
                  <span style={{ color: "#60a5fa" }}>Observed average:</span> X {fmt(result.baselineTraffic)}, Y {text(result.baselineValue)}
                  {result.estimate !== null && <> · <span style={{ color: scenarioColor }}>Scenario:</span> X {fmt(result.scenarioTraffic)}, Y {text(result.estimate)}</>}
                </div>
                <p style={{ color: "#a9bad4", fontSize: 11, margin: "6px 0 0" }}>The trend line shows the median metric value per traffic band across all observed hours. The yellow dot moves along it as you change the slider. {result.linearFallback ? "This estimate uses a linear regression fit; model validation did not pass, so treat it as directional." : result.estimate !== null ? "Axes expand for the scenario; raw dot positions do not change." : "No scenario dot is shown without an estimate."}</p>
              </div>
            );
          })()}
          <div style={{ color: "#a9bad4", fontSize: 11 }}>Available hourly values: metric {metricHours}/{history.values.length} · traffic {trafficHours}/{history.traffic.length} · matched {points.length}/{history.traffic.length}. Missing data is not treated as zero.</div>
          {periods && <div style={{ ...card, color: "#cbd5e1", fontSize: 12 }}>
            <strong>Relationship over time:</strong>{" "}
            Recent 7 days PCC {periods.recent.pcc === null ? "unavailable" : periods.recent.pcc.toFixed(2)} ({periods.recent.paired}/{periods.recent.hours} paired hours)
            {" · "}Earlier {historyDays - 7} days PCC {periods.earlier.pcc === null ? "unavailable" : periods.earlier.pcc.toFixed(2)} ({periods.earlier.paired}/{periods.earlier.hours} paired hours).
            {periods.recent.pcc !== null && periods.earlier.pcc !== null && Math.abs(periods.recent.pcc - periods.earlier.pcc) >= 0.5
              && <div role="status" style={{ color: "#fbbf24" }}>Correlation differs by at least 0.5 between periods; the older relationship may not represent recent conditions.</div>}
            <div style={{ color: "#a9bad4", fontSize: 11 }}>Each comparison needs 24 paired hours, 50% coverage and variation. PCC only compares correlation; similar values do not rule out other changes.</div>
          </div>}
          {result.reason && result.estimate !== null && !result.linearFallback && <div role="status" style={{ color: "#fbbf24" }}>{result.reason}</div>}
          {result.extrapolated && <div role="status" style={{ color: "#fbbf24" }}>Extrapolation: this scenario is allowed, but traffic is outside the observed range ({fmt(Math.min(...points.map(p => p.traffic)))}–{fmt(Math.max(...points.map(p => p.traffic)))}); {result.estimate === null ? "no validated prediction is shown." : "real results may differ from the model."}</div>}
          {result.estimate !== null && !result.constantRate && <div>Approximate 95% prediction range: <strong>{text(result.lower)} – {text(result.upper)}</strong>. Held-out error improvement versus a constant baseline: {result.validationImprovement === null ? "unavailable" : `${fmt(result.validationImprovement * 100)}%`}.</div>}
          {denominatorMatches && result.estimate !== null && <div>Estimated {context.mobileSession ? "affected sessions" : "failed requests"}: <strong>{fmt(result.scenarioTraffic * result.estimate / 100)} per hour</strong> under this scenario.</div>}
          {result.estimate !== null && comparableThresholds && <div>Threshold status: <strong>{severity(result.baselineValue)} → {severity(result.estimate)}</strong> (warning {text(warningThreshold)}, critical {text(criticalThreshold)}).</div>}
          {result.estimate !== null && warningThreshold !== undefined && criticalThreshold !== undefined && !comparableThresholds && <div>Threshold status is not compared because the configured thresholds may not apply to hourly totals.</div>}
          <div style={{ color: "#a9bad4", fontSize: 11 }}>History: {new Date(history.startMs).toLocaleString()} – {new Date(history.endMs).toLocaleString()}, hourly. Baseline is the mean of paired hours over this history, not necessarily the selected bucket or current value. {context.mobileSession ? "Mobile session starts may be delayed; the latest two hours are excluded. " : ""}This is an association-based what-if, not evidence of causation or a guarantee. Workload mix, saturation and other factors may change the result.</div>
        </div>}
      </div>
    </PopupWindow>
  </div>, document.body);
}
