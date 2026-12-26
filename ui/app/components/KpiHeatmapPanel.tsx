import { PopupWindow, PopupCloseButton } from "./PopupWindow";
import React from "react";
import { createPortal } from "react-dom";
import { escapeHtml } from "./escapeHtml";
import { AnalysisWindowControl } from "./AnalysisWindowControl";
import { formatQueryError, isScanLimitError } from "./HistoryChunkRetry";

// ─── Types & Constants ────────────────────────────────────────────────────────

export interface KpiHeatmapPanelProps {
  label: string;
  color?: string;
  pos: { x: number; y: number };
  onDragStart: (event: React.MouseEvent<HTMLDivElement>) => void;
  onClose: () => void;
  getRequeryData: (days: number) => Promise<{ values: number[]; bucketMs: number; unit?: string; startMs?: number }>;
  getRequeryDataUnlimited?: (days: number) => Promise<{ values: number[]; bucketMs: number; unit?: string; startMs?: number }>;
  neutralAnalysis?: boolean;
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const DAYS  = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const fmtHour = (h: number) =>
  h === 0 ? "12am" : h < 12 ? `${h}am` : h === 12 ? "12pm" : `${h - 12}pm`;

type LevelKey = "nodata" | "baseline" | "low" | "warm" | "hot" | "spike";
type HighlightMode = "hotzone" | "worstHour" | "worstDay" | null;

const LEVELS: { key: LevelKey; label: string; color: string; tip: string }[] = [
  { key: "nodata",   label: "No Data",  color: "rgba(255,255,255,0.07)", tip: "No recorded data for this hour × day slot" },
  { key: "baseline", label: "Baseline", color: "rgba(69,137,255,0.18)",  tip: "Normal — at or near average (< 0.1σ relative)" },
  { key: "low",      label: "Low",      color: "rgba(69,137,255,0.55)",  tip: "Slightly above average (0.1–0.75σ)" },
  { key: "warm",     label: "Warm",     color: "#FFF04D",                tip: "Moderately elevated (0.75–1.5σ)" },
  { key: "hot",      label: "Hot",      color: "#FF3D9A",                tip: "Significantly elevated (1.5–2.5σ)" },
  { key: "spike",    label: "Spike",    color: "#FF073A",                tip: "Critical spike (> 2.5σ above average)" },
];

function formatVal(val: number, unit?: string): string {
  if (unit === "/active session-min") return `${new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4, useGrouping: false }).format(val)}${unit}`;
  if (unit === "ms") return val >= 1000 ? `${(val / 1000).toFixed(2)} s` : `${val.toFixed(0)} ms`;
  if (unit === "s") return val >= 1 ? `${val.toFixed(2)} s` : `${(val * 1000).toFixed(0)} ms`;
  if (unit === "%") return `${val.toFixed(1)}%`;
  return `${val.toFixed(2)}${unit ? ` ${unit}` : ""}`;
}

function getLevel(zVal: number | null): LevelKey {
  if (zVal === null) return "nodata";
  if (zVal >= 2.5)   return "spike";
  if (zVal >= 1.5)   return "hot";
  if (zVal >= 0.75)  return "warm";
  if (zVal >= 0.1)   return "low";
  return "baseline";
}

function levelColor(key: LevelKey): string {
  return LEVELS.find(l => l.key === key)!.color;
}

// ─── Grid Builders ────────────────────────────────────────────────────────────

function buildGrid(values: number[], bucketMs: number, startMs = Date.now() - values.length * bucketMs): (number | null)[][] {
  const sums = Array.from({ length: 7 }, () => new Array(24).fill(0));
  const cnts = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) continue;
    const d = new Date(startMs + i * bucketMs);
    sums[d.getDay()][d.getHours()] += values[i];
    cnts[d.getDay()][d.getHours()]++;
  }
  return Array.from({ length: 7 }, (_, dow) =>
    HOURS.map(h => cnts[dow][h] > 0 ? sums[dow][h] / cnts[dow][h] : null)
  );
}

function buildZGrid(grid: (number | null)[][]): (number | null)[][] {
  const allVals = grid.flat().filter((v): v is number => v !== null);
  if (allVals.length === 0) return grid.map(row => row.map(() => null));
  const mean = allVals.reduce((a, b) => a + b, 0) / allVals.length;
  const std  = Math.sqrt(allVals.reduce((a, b) => a + (b - mean) ** 2, 0) / allVals.length) || 1;
  return grid.map(row => row.map(v => v !== null ? Math.max(0, (v - mean) / std) : null));
}

// ─── Analysis Engine ──────────────────────────────────────────────────────────

interface HeatAnalysis {
  hotZoneText: string;
  worstDayText: string;
  worstHourText: string;
  worstHourIdx: number;
  worstDayIdx: number;
  hotHours: number[];
  hotCellCount: number;
  spikeCellCount: number;
  insights: string[];
  recommendations: string[];
}

function analyzeGrid(grid: (number | null)[][], label: string, unit?: string, neutral = false): HeatAnalysis {
  const zGrid = buildZGrid(grid);

  const hourRaw = HOURS.map(h => {
    const vals = DAYS.map((_, d) => grid[d][h]).filter((v): v is number => v !== null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  });
  const hourZ = HOURS.map(h => {
    const vals = DAYS.map((_, d) => zGrid[d][h]).filter((v): v is number => v !== null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  });
  const dayRaw = DAYS.map((_, d) => {
    const vals = HOURS.map(h => grid[d][h]).filter((v): v is number => v !== null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  });
  const dayZ = DAYS.map((_, d) => {
    const vals = HOURS.map(h => zGrid[d][h]).filter((v): v is number => v !== null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  });

  const worstHourIdx = hourZ.indexOf(Math.max(...hourZ));
  const worstDayIdx  = dayZ.indexOf(Math.max(...dayZ));
  const hotHours     = HOURS.filter(h => hourZ[h] >= 0.75);

  let hotZoneText = "No significant hot zone detected";
  if (hotHours.length > 0) {
    const ranges: number[][] = [];
    let cur = [hotHours[0]];
    for (let i = 1; i < hotHours.length; i++) {
      if (hotHours[i] === hotHours[i - 1] + 1) cur.push(hotHours[i]);
      else { ranges.push(cur); cur = [hotHours[i]]; }
    }
    ranges.push(cur);
    const longest = ranges.reduce((a, b) => b.length > a.length ? b : a);
    hotZoneText = longest.length === 1
      ? `${fmtHour(longest[0])} daily`
      : `${fmtHour(longest[0])}–${fmtHour(longest[longest.length - 1] + 1)} daily`;
  }

  const hotCellCount   = DAYS.flatMap((_, d) => HOURS.map(h => zGrid[d][h])).filter(v => v !== null && (v as number) >= 1.5).length;
  const spikeCellCount = DAYS.flatMap((_, d) => HOURS.map(h => zGrid[d][h])).filter(v => v !== null && (v as number) >= 2.5).length;

  const weekdayRaw = [1, 2, 3, 4, 5].reduce((a, d) => a + dayRaw[d], 0) / 5;
  const weekendRaw = [0, 6].reduce((a, d) => a + dayRaw[d], 0) / 2;
  const weekdayZ   = [1, 2, 3, 4, 5].reduce((a, d) => a + dayZ[d], 0) / 5;
  const weekendZ   = [0, 6].reduce((a, d) => a + dayZ[d], 0) / 2;

  const insights: string[] = [];
  const recs: string[] = [];
  const peakZ   = hourZ[worstHourIdx];
  const peakRaw = hourRaw[worstHourIdx];

  if (peakZ >= 2.5)       insights.push(`Critical ${label} at ${fmtHour(worstHourIdx)} — avg ${formatVal(peakRaw, unit)}.`);
  else if (peakZ >= 1.5)  insights.push(`${label} consistently elevated at ${fmtHour(worstHourIdx)} — avg ${formatVal(peakRaw, unit)}.`);
  else if (peakZ >= 0.75) insights.push(`Elevated ${label} stress at ${fmtHour(worstHourIdx)} — mildly above average throughout the week.`);
  else                    insights.push(`${label} is broadly consistent throughout the day.`);

  if (weekdayZ > 0.1 && weekdayZ > weekendZ * 1.5) {
    insights.push(`Weekday avg ${formatVal(weekdayRaw, unit)} vs weekend ${formatVal(weekendRaw, unit)} — business-hours pattern with conversion risk.`);
    recs.push("Scale front-end and API capacity before weekday peak hours to protect conversion rates.");
  } else if (weekendZ > 0.1 && weekendZ > weekdayZ * 1.5) {
    insights.push(`Weekend avg ${formatVal(weekendRaw, unit)} vs weekday ${formatVal(weekdayRaw, unit)} — leisure or consumer traffic pattern.`);
    recs.push("Consider caching strategies to absorb leisure traffic spikes on Saturday–Sunday.");
  } else {
    insights.push(`Consistent across weekdays (avg ${formatVal(weekdayRaw, unit)}) and weekends (avg ${formatVal(weekendRaw, unit)}).`);
  }

  if (spikeCellCount > 0) {
    insights.push(`${spikeCellCount} critical spike cell${spikeCellCount > 1 ? "s" : ""} — high conversion loss risk during these windows.`);
    recs.push(`Investigate ${spikeCellCount} spike window${spikeCellCount > 1 ? "s" : ""} around ${fmtHour(worstHourIdx)} on ${DAYS[worstDayIdx]}.`);
  }
  if (hotHours.length > 0) {
    recs.push(`Hot window ${fmtHour(hotHours[0])}–${fmtHour(hotHours[hotHours.length - 1] + 1)} — pre-warm capacity before this window.`);
  }
  if (recs.length === 0) recs.push(`No significant action needed — ${label} looks healthy.`);

  if (neutral) {
    insights.length = 0;
    recs.length = 0;
    insights.push(`Highest average hour: ${fmtHour(worstHourIdx)} (${formatVal(peakRaw, unit)}). Colors show values relative to this series, not health.`);
    insights.push(`${hotCellCount} elevated cells and ${spikeCellCount} spike cells relative to the overall mean.`);
    recs.push("Compare these time windows with other evidence before drawing conclusions about cause or impact.");
  }
  return {
    hotZoneText,
    worstDayText:  `${DAYS[worstDayIdx]} (avg ${formatVal(dayRaw[worstDayIdx], unit)})`,
    worstHourText: `${fmtHour(worstHourIdx)} (avg ${formatVal(hourRaw[worstHourIdx], unit)})`,
    worstHourIdx, worstDayIdx, hotHours,
    hotCellCount, spikeCellCount, insights, recommendations: recs,
  };
}

// ─── PDF Export ───────────────────────────────────────────────────────────────

function exportKpiHeatmapPdf(grid: (number | null)[][], zGrid: (number | null)[][], analysis: HeatAnalysis, label: string, unit?: string, neutral = false, days = 30) {
  const ts = new Date().toLocaleString();
  const safeLabel = escapeHtml(label);
  const cellTd = (dow: number, h: number) => {
    const col = levelColor(getLevel(zGrid[dow][h]));
    return `<td style="width:44px;height:17px;background:${col};border-radius:3px;border:1px solid rgba(255,255,255,0.04)"></td>`;
  };
  const legend = LEVELS.map(l =>
    `<span style="display:inline-flex;align-items:center;gap:4px;margin-right:10px"><span style="display:inline-block;width:12px;height:12px;border-radius:2px;background:${l.color};border:1px solid rgba(255,255,255,0.12)"></span><span style="font-size:10px;opacity:0.65">${l.label}</span></span>`
  ).join("");
  const insHtml = analysis.insights.map(s => `<div style="margin-bottom:5px;padding:7px 11px;background:rgba(128,128,128,0.07);border-radius:6px;font-size:12px;line-height:1.5">&#x1F4A1; ${escapeHtml(s)}</div>`).join("");
  const recHtml = analysis.recommendations.map(s => `<div style="margin-bottom:5px;padding:7px 11px;background:rgba(69,137,255,0.07);border:1px solid rgba(69,137,255,0.15);border-radius:6px;font-size:12px;line-height:1.5">&#x2192; ${escapeHtml(s)}</div>`).join("");

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${safeLabel} Heatmap — NavigatorIQ</title>
<style>
  @media print{body{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}@page{margin:.6in;size:A4}.pb{page-break-before:always}}
  body{font-family:'Segoe UI',system-ui,sans-serif;background:#0f1223;color:#e8eaf0;margin:0;padding:24px}
  h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:20px 0 10px}
  table{border-collapse:separate;border-spacing:2px}
</style></head><body>
<h1>&#x1F4C5; ${safeLabel} Heatmap — NavigatorIQ</h1>
<div style="font-size:11px;opacity:0.4;margin-bottom:18px">Generated ${ts} · ${days}-day analysis (Sun–Sat, 12am–11pm)</div>
<table>
  <tr><td style="width:34px"></td>${DAYS.map(d => `<td style="text-align:center;font-size:10px;font-weight:700;padding-bottom:4px;opacity:0.55">${d}</td>`).join("")}</tr>
  ${HOURS.map(h => `<tr><td style="width:34px;text-align:right;padding-right:5px;font-size:9px;opacity:0.45;white-space:nowrap">${fmtHour(h)}</td>${DAYS.map((_, d) => cellTd(d, h)).join("")}</tr>`).join("")}
</table>
<div style="margin:14px 0 24px">${legend}</div>
<div class="pb"></div>
<h2>Analysis</h2>
<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;margin-bottom:18px">
  <div style="background:rgba(255,7,58,0.08);border:1px solid rgba(255,7,58,0.25);border-radius:8px;padding:10px 13px">
    <div style="font-size:9px;opacity:0.5;text-transform:uppercase;margin-bottom:3px">Hot Zone</div>
    <div style="font-size:13px;font-weight:700;color:#FF3D9A">${escapeHtml(analysis.hotZoneText)}</div>
  </div>
  <div style="background:rgba(255,131,43,0.08);border:1px solid rgba(255,131,43,0.25);border-radius:8px;padding:10px 13px">
    <div style="font-size:9px;opacity:0.5;text-transform:uppercase;margin-bottom:3px">${neutral ? "Highest Hour" : "Worst Hour"}</div>
    <div style="font-size:13px;font-weight:700;color:#FF832B">${escapeHtml(analysis.worstHourText)}</div>
  </div>
  <div style="background:rgba(255,240,77,0.08);border:1px solid rgba(255,240,77,0.25);border-radius:8px;padding:10px 13px">
    <div style="font-size:9px;opacity:0.5;text-transform:uppercase;margin-bottom:3px">${neutral ? "Highest Day" : "Worst Day"}</div>
    <div style="font-size:13px;font-weight:700;color:#FFF04D">${escapeHtml(analysis.worstDayText)}</div>
  </div>
</div>
<h2>Insights</h2>${insHtml}
<h2>Recommendations</h2>${recHtml}
<div style="margin-top:28px;padding-top:12px;border-top:1px solid rgba(255,255,255,0.07);font-size:10px;opacity:0.3">${safeLabel} Heatmap · NavigatorIQ</div>
</body></html>`;

  const w = window.open("", "_blank");
  if (!w) return;
  w.document.write(html);
  w.document.close();
  setTimeout(() => w.print(), 400);
}

// ─── Component ────────────────────────────────────────────────────────────────

export function KpiHeatmapPanel({ label, color = "#4589FF", pos, onDragStart, onClose, getRequeryData, getRequeryDataUnlimited, neutralAnalysis = false }: KpiHeatmapPanelProps) {
  const [days, setDays] = React.useState(30);
  const [noScanLimit, setNoScanLimit] = React.useState(false);
  const [scanLimitHit, setScanLimitHit] = React.useState(false);
  const [values, setValues]               = React.useState<number[]>([]);
  const [unit, setUnit]                   = React.useState<string | undefined>();
  const [activeBucketMs, setActiveBucketMs] = React.useState(3_600_000);
  const [loading, setLoading]             = React.useState(true);
  const [error, setError]                 = React.useState<string | null>(null);
  const [startMs, setStartMs]             = React.useState<number | undefined>();
  const [hover, setHover]                 = React.useState<{ dow: number; hour: number; val: number | null } | null>(null);
  const [filterLevel, setFilterLevel]     = React.useState<LevelKey | null>(null);
  const [showAnalysis, setShowAnalysis]   = React.useState(false);
  const [highlightMode, setHighlightMode] = React.useState<HighlightMode>(null);
  const [panelH, setPanelH]               = React.useState(620);
  const [panelW, setPanelW]               = React.useState(352);
  const resizeRef = React.useRef<{ startY: number; startH: number; startX: number; startW: number; mode: "v" | "h" | "both" } | null>(null);

  React.useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setScanLimitHit(false);
    const fetcher = noScanLimit && getRequeryDataUnlimited ? getRequeryDataUnlimited : getRequeryData;
    fetcher(days)
      .then(result => {
        if (!active) return;
        if (result.values.length > 0) {
          setValues(result.values);
          setActiveBucketMs(result.bucketMs);
          setUnit(result.unit);
          setStartMs(result.startMs);
        } else setError("No history returned.");
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(formatQueryError(err));
        if (isScanLimitError(err) && !noScanLimit && getRequeryDataUnlimited) setScanLimitHit(true);
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [days, noScanLimit]); // eslint-disable-line react-hooks/exhaustive-deps

  React.useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!resizeRef.current) return;
      const { mode, startY, startH, startX, startW } = resizeRef.current;
      if (mode === "v" || mode === "both") setPanelH(Math.max(400, startH + (e.clientY - startY)));
      if (mode === "h" || mode === "both") setPanelW(Math.max(352, startW + (e.clientX - startX)));
    };
    const onUp = () => { resizeRef.current = null; };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  const grid  = React.useMemo(() => buildGrid(values, activeBucketMs, startMs), [values, activeBucketMs, startMs]);
  const zGrid = React.useMemo(() => buildZGrid(grid), [grid]);
  const analysis = React.useMemo(
    () => grid.some(row => row.some(v => v !== null)) ? analyzeGrid(grid, label, unit, neutralAnalysis) : null,
    [grid, label, unit, neutralAnalysis]
  );

  const toggleFilter = (key: LevelKey) => setFilterLevel(prev => prev === key ? null : key);

  const highlightedHours = React.useMemo<Set<number>>(() => {
    if (!analysis) return new Set();
    if (highlightMode === "hotzone")   return new Set(analysis.hotHours);
    if (highlightMode === "worstHour") return new Set([analysis.worstHourIdx]);
    return new Set();
  }, [highlightMode, analysis]);

  const highlightedDays = React.useMemo<Set<number>>(() => {
    if (!analysis || highlightMode !== "worstDay") return new Set();
    return new Set([analysis.worstDayIdx]);
  }, [highlightMode, analysis]);

  const isCellHighlighted = (dow: number, h: number): boolean => {
    if (!highlightMode) return true;
    if (highlightMode === "worstDay") return highlightedDays.has(dow);
    return highlightedHours.has(h);
  };

  const cellOpacity = (key: LevelKey, dow: number, h: number) => {
    if (!isCellHighlighted(dow, h)) return 0.07;
    return filterLevel ? (key === filterLevel ? 1 : 0.1) : 1;
  };

  const handleCardClick = (mode: HighlightMode) => {
    setHighlightMode(prev => prev === mode ? null : mode);
    if (!showAnalysis) setShowAnalysis(true);
  };

  const CELL_W = 34, CELL_H = 18, GAP = 2, LEFT_PAD = 48;

  return createPortal(
    <PopupWindow style={{
      position: "fixed", left: pos.x, top: pos.y, zIndex: 100012,
      background: "linear-gradient(135deg, #0f1117 0%, #131720 100%)",
      border: "1px solid rgba(69,137,255,0.3)", borderRadius: 12,
      boxShadow: "0 8px 40px rgba(0,0,0,0.7)", width: panelW,
      userSelect: "none", fontFamily: "'Segoe UI',system-ui,sans-serif", color: "#e8eaf0",
      height: panelH, display: "flex", flexDirection: "column" as const,
    }}>
      {/* Header */}
      <div onMouseDown={onDragStart} style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 14px 10px", cursor: "grab", borderBottom: "1px solid rgba(255,255,255,0.07)" }}>
        <span style={{ fontSize: 15 }}>&#x1F4C5;</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <span style={{ color, marginRight: 5 }}>&#x25CF;</span>{label} Heatmap
          </div>
          <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginTop: 1 }}>
            {loading ? `Loading ${days}-day window…` : `Hour × day · ${days} days${neutralAnalysis ? " · relative values, not health" : ""}`}
          </div>
        </div>
        <div style={{ display: "flex", gap: 5, alignItems: "center", flexShrink: 0 }}>
          <button
            onClick={() => exportKpiHeatmapPdf(grid, zGrid, analysis ?? analyzeGrid(grid, label, unit, neutralAnalysis), label, unit, neutralAnalysis, days)}
            disabled={loading || !!error}
            style={{ fontSize: 10, padding: "3px 9px", background: "rgba(69,137,255,0.1)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 5, color: "#4589FF", cursor: "pointer", fontWeight: 600 }}
            title="Export as PDF"
          >PDF</button>
          <button
            onClick={() => setShowAnalysis(p => !p)}
            style={{ fontSize: 10, padding: "3px 9px", background: showAnalysis ? "rgba(255,61,154,0.15)" : "rgba(128,128,128,0.08)", border: `1px solid ${showAnalysis ? "rgba(255,61,154,0.4)" : "rgba(128,128,128,0.2)"}`, borderRadius: 5, color: showAnalysis ? "#FF3D9A" : "#ccc", cursor: "pointer", fontWeight: 600 }}
          >{showAnalysis ? "▲ Analyze" : "▼ Analyze"}</button>
          <PopupCloseButton onClick={onClose} style={{ background: "none", border: "none", color: "rgba(255,255,255,0.4)", fontSize: 18, cursor: "pointer", padding: 0, lineHeight: 1 }}>&#x2715;</PopupCloseButton>
        </div>
      </div>

      {/* Body */}
      <div style={{ padding: "13px 14px 12px", overflowY: "auto", flex: 1 }}>
        <AnalysisWindowControl days={days} onChange={setDays} />
        {loading ? (
          <div style={{ textAlign: "center", color: "rgba(255,255,255,0.4)", padding: 32, fontSize: 13 }}>Loading {days} days of data…</div>
        ) : error ? (
          <div>
            <div role="alert" style={{ color: "#F87171", fontSize: 12 }}>{error}</div>
            {scanLimitHit && (
              <button type="button" onClick={() => { setError(null); setScanLimitHit(false); setNoScanLimit(true); }}
                style={{ display: "block", marginTop: 8, padding: "4px 12px", fontSize: 11, background: "rgba(255,167,38,0.12)", border: "1px solid rgba(255,167,38,0.4)", borderRadius: 4, color: "#FFA726", cursor: "pointer", fontFamily: "inherit" }}>
                Retry without scan limit (may increase costs)
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Day headers */}
            <div style={{ display: "flex", marginLeft: LEFT_PAD, marginBottom: 4, gap: GAP }}>
              {DAYS.map((d, di) => (
                <div key={d} style={{ width: CELL_W, textAlign: "center", fontSize: 9, color: "rgba(255,255,255,0.4)", fontWeight: 700, opacity: highlightedDays.size > 0 && !highlightedDays.has(di) ? 0.2 : 1 }}>{d}</div>
              ))}
            </div>

            {/* Grid */}
            {HOURS.map(h => (
              <div key={h} style={{ display: "flex", alignItems: "center", marginBottom: GAP, gap: GAP }}>
                <div style={{ width: LEFT_PAD - GAP, textAlign: "right", paddingRight: 6, fontSize: 9, color: "rgba(255,255,255,0.3)", flexShrink: 0, opacity: highlightedHours.size > 0 && !highlightedHours.has(h) ? 0.15 : 1 }}>{fmtHour(h)}</div>
                {DAYS.map((_, dow) => {
                  const val  = grid[dow][h];
                  const zVal = zGrid[dow][h];
                  const key  = getLevel(zVal);
                  const isHov = hover?.dow === dow && hover?.hour === h;
                  const hl   = isCellHighlighted(dow, h);
                  return (
                    <div
                      key={dow}
                      style={{
                        width: CELL_W, height: CELL_H, borderRadius: 3,
                        background: levelColor(key),
                        opacity: cellOpacity(key, dow, h),
                        border: isHov ? "1px solid rgba(255,255,255,0.6)" : highlightMode && hl ? "1px solid rgba(255,255,255,0.2)" : "1px solid transparent",
                        boxSizing: "border-box" as const,
                        transition: "opacity 0.15s ease",
                      }}
                      onMouseEnter={() => setHover({ dow, hour: h, val })}
                      onMouseLeave={() => setHover(null)}
                    />
                  );
                })}
              </div>
            ))}

            {/* Tooltip */}
            <div style={{ height: 22, marginTop: 5, fontSize: 11, color: "rgba(255,255,255,0.5)", textAlign: "center" }}>
              {hover
                ? (hover.val !== null
                    ? `${DAYS[hover.dow]} ${fmtHour(hover.hour)} — avg ${formatVal(hover.val, unit)}`
                    : `${DAYS[hover.dow]} ${fmtHour(hover.hour)} — no data`)
                : highlightMode
                  ? `Highlighted: ${highlightMode === "hotzone" ? "Hot Zone hours" : highlightMode === "worstHour" ? neutralAnalysis ? "Highest Hour row" : "Worst Hour row" : neutralAnalysis ? "Highest Day column" : "Worst Day column"} — click card to clear`
                  : "Hover a cell · click insight cards to highlight sections"}
            </div>

            {/* Legend */}
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", justifyContent: "center", marginTop: 6, paddingTop: 8, borderTop: "1px solid rgba(255,255,255,0.06)" }}>
              {LEVELS.map(({ key, label: lbl, color: lcol, tip }) => (
                <div key={key} onClick={() => toggleFilter(key)} title={neutralAnalysis && key === "spike" ? "Spike (> 2.5σ above average)" : tip} style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer", padding: "3px 7px", borderRadius: 5, background: filterLevel === key ? "rgba(255,255,255,0.09)" : "transparent", border: filterLevel === key ? "1px solid rgba(255,255,255,0.18)" : "1px solid transparent", transition: "all 0.12s ease" }}>
                  <div style={{ width: 10, height: 10, borderRadius: 2, background: lcol, border: "1px solid rgba(255,255,255,0.1)", flexShrink: 0 }} />
                  <span style={{ fontSize: 9, opacity: filterLevel && filterLevel !== key ? 0.35 : 0.75, fontWeight: filterLevel === key ? 700 : 400 }}>{lbl}</span>
                </div>
              ))}
              {filterLevel && <div onClick={() => setFilterLevel(null)} style={{ fontSize: 9, opacity: 0.45, cursor: "pointer", alignSelf: "center", padding: "3px 6px", borderRadius: 4, background: "rgba(255,255,255,0.05)" }}>&#x2715; Clear</div>}
            </div>

            {/* Heat summary strip — always visible when anomalies exist */}
            {analysis && !showAnalysis && (analysis.hotCellCount > 0 || analysis.spikeCellCount > 0) && (
              <div style={{ marginTop: 8, padding: "6px 10px", background: "rgba(255,7,58,0.06)", border: "1px solid rgba(255,7,58,0.15)", borderRadius: 6, fontSize: 10, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" as const }}>
                <span style={{ color: "#FF3D9A", fontWeight: 700 }}>&#x26A1;</span>
                <span style={{ color: "#FF832B", fontWeight: 600 }}>{neutralAnalysis ? "Highest" : "Worst"}: {analysis.worstHourText}</span>
                {analysis.spikeCellCount > 0 && <span style={{ color: "#FF073A", fontWeight: 600 }}>{analysis.spikeCellCount} spike{analysis.spikeCellCount > 1 ? "s" : ""}</span>}
                {analysis.hotCellCount > 0 && <span style={{ color: "rgba(255,61,154,0.9)" }}>{analysis.hotCellCount} hot cell{analysis.hotCellCount > 1 ? "s" : ""}</span>}
                {analysis.hotZoneText !== "No significant hot zone detected" && <span style={{ color: "rgba(255,255,255,0.4)" }}>· hot zone {analysis.hotZoneText}</span>}
                <button type="button" onClick={() => setShowAnalysis(true)} style={{ marginLeft: "auto", fontSize: 9, background: "none", border: "none", color: "rgba(255,255,255,0.4)", cursor: "pointer", padding: 0, textDecoration: "underline" }}>Full analysis ▼</button>
              </div>
            )}

            {/* Analysis */}
            {showAnalysis && analysis && (
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid rgba(255,255,255,0.07)" }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 7, marginBottom: 12 }}>
                  {/* HOT ZONE */}
                  <div
                    onClick={() => handleCardClick("hotzone")}
                    title="Click to highlight Hot Zone hours in the heatmap"
                    style={{
                      background: highlightMode === "hotzone" ? "rgba(255,7,58,0.18)" : "rgba(255,7,58,0.07)",
                      border: `1px solid ${highlightMode === "hotzone" ? "rgba(255,7,58,0.6)" : "rgba(255,7,58,0.2)"}`,
                      borderRadius: 8, padding: "7px 10px", cursor: "pointer",
                      transform: highlightMode === "hotzone" ? "scale(1.03)" : "scale(1)",
                      transition: "all 0.15s ease",
                      boxShadow: highlightMode === "hotzone" ? "0 0 12px rgba(255,7,58,0.3)" : "none",
                    }}
                  >
                    <div style={{ fontSize: 9, opacity: 0.5, textTransform: "uppercase" as const, marginBottom: 2, letterSpacing: "0.04em" }}>Hot Zone</div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "#FF3D9A" }}>{analysis.hotZoneText}</div>
                    {highlightMode === "hotzone" && <div style={{ fontSize: 8, color: "#FF3D9A", opacity: 0.65, marginTop: 3 }}>&#x25CF; highlighted</div>}
                  </div>
                  {/* WORST HOUR */}
                  <div
                    onClick={() => handleCardClick("worstHour")}
                    title={`Click to highlight the ${neutralAnalysis ? "Highest" : "Worst"} Hour row in the heatmap`}
                    style={{
                      background: highlightMode === "worstHour" ? "rgba(255,131,43,0.18)" : "rgba(255,131,43,0.07)",
                      border: `1px solid ${highlightMode === "worstHour" ? "rgba(255,131,43,0.6)" : "rgba(255,131,43,0.2)"}`,
                      borderRadius: 8, padding: "7px 10px", cursor: "pointer",
                      transform: highlightMode === "worstHour" ? "scale(1.03)" : "scale(1)",
                      transition: "all 0.15s ease",
                      boxShadow: highlightMode === "worstHour" ? "0 0 12px rgba(255,131,43,0.3)" : "none",
                    }}
                  >
                    <div style={{ fontSize: 9, opacity: 0.5, textTransform: "uppercase" as const, marginBottom: 2, letterSpacing: "0.04em" }}>{neutralAnalysis ? "Highest Hour" : "Worst Hour"}</div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "#FF832B" }}>{analysis.worstHourText}</div>
                    {highlightMode === "worstHour" && <div style={{ fontSize: 8, color: "#FF832B", opacity: 0.65, marginTop: 3 }}>&#x25CF; highlighted</div>}
                  </div>
                  {/* WORST DAY */}
                  <div
                    onClick={() => handleCardClick("worstDay")}
                    title={`Click to highlight the ${neutralAnalysis ? "Highest" : "Worst"} Day column in the heatmap`}
                    style={{
                      background: highlightMode === "worstDay" ? "rgba(255,240,77,0.18)" : "rgba(255,240,77,0.07)",
                      border: `1px solid ${highlightMode === "worstDay" ? "rgba(255,240,77,0.5)" : "rgba(255,240,77,0.2)"}`,
                      borderRadius: 8, padding: "7px 10px", cursor: "pointer",
                      transform: highlightMode === "worstDay" ? "scale(1.03)" : "scale(1)",
                      transition: "all 0.15s ease",
                      boxShadow: highlightMode === "worstDay" ? "0 0 12px rgba(255,240,77,0.2)" : "none",
                    }}
                  >
                    <div style={{ fontSize: 9, opacity: 0.5, textTransform: "uppercase" as const, marginBottom: 2, letterSpacing: "0.04em" }}>{neutralAnalysis ? "Highest Day" : "Worst Day"}</div>
                    <div style={{ fontSize: 11, fontWeight: 700, color: "#FFF04D" }}>{analysis.worstDayText}</div>
                    {highlightMode === "worstDay" && <div style={{ fontSize: 8, color: "#FFF04D", opacity: 0.65, marginTop: 3 }}>&#x25CF; highlighted</div>}
                  </div>
                </div>

                <div style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase" as const, opacity: 0.4, marginBottom: 5, letterSpacing: "0.06em" }}>Insights</div>
                <div style={{ display: "flex", flexDirection: "column" as const, gap: 4, marginBottom: 10 }}>
                  {analysis.insights.map((ins, i) => <div key={i} style={{ fontSize: 11, padding: "5px 9px", background: "rgba(128,128,128,0.05)", border: "1px solid rgba(128,128,128,0.1)", borderRadius: 5, lineHeight: 1.5 }}>&#x1F4A1; {ins}</div>)}
                </div>
                <div style={{ fontSize: 9, fontWeight: 700, textTransform: "uppercase" as const, opacity: 0.4, marginBottom: 5, letterSpacing: "0.06em" }}>Recommendations</div>
                <div style={{ display: "flex", flexDirection: "column" as const, gap: 4 }}>
                  {analysis.recommendations.map((rec, i) => <div key={i} style={{ fontSize: 11, padding: "5px 9px", background: "rgba(69,137,255,0.05)", border: "1px solid rgba(69,137,255,0.13)", borderRadius: 5, lineHeight: 1.5 }}>&#x2192; {rec}</div>)}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Right-edge horizontal resize */}
      <div
        onMouseDown={e => { e.stopPropagation(); resizeRef.current = { startY: e.clientY, startH: panelH, startX: e.clientX, startW: panelW, mode: "h" }; }}
        style={{ position: "absolute", top: 40, bottom: 20, right: 0, width: 6, cursor: "ew-resize" }}
      />
      {/* Corner resize handle (both axes) */}
      <div
        onMouseDown={e => { e.stopPropagation(); resizeRef.current = { startY: e.clientY, startH: panelH, startX: e.clientX, startW: panelW, mode: "both" }; }}
        style={{ position: "absolute", bottom: 0, right: 0, width: 18, height: 18, cursor: "nwse-resize", display: "flex", alignItems: "flex-end", justifyContent: "flex-end", padding: "3px" }}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" style={{ opacity: 0.35 }}>
          <line x1="2" y1="10" x2="10" y2="2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
          <line x1="5" y1="10" x2="10" y2="5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
        </svg>
      </div>
    </PopupWindow>,
    document.body
  );
}
