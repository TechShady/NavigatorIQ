import { PopupWindow, PopupCloseButton } from "./PopupWindow";
import React, { useMemo, useState, useCallback, useEffect, useRef } from "react";
import { LoadingSpinner } from "./LoadingSpinner";
import { escapeHtml } from "./escapeHtml";
import { prepareForecastHistory } from "./forecastHistory";

// ─── Linear regression forecast ───
export function linearForecast(data: number[], forecastBuckets: number): number[] {
  const n = data.length;
  if (n < 2) return new Array(forecastBuckets).fill(data[0] ?? 0);
  let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0;
  for (let i = 0; i < n; i++) {
    sumX += i; sumY += data[i]; sumXY += i * data[i]; sumX2 += i * i;
  }
  const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;
  const forecast: number[] = [];
  for (let i = 0; i < forecastBuckets; i++) forecast.push(Math.max(0, intercept + slope * (n + i)));
  return forecast;
}

// ─── Holt-Winters (double exponential smoothing) ───
export function holtWintersForecast(data: number[], forecastBuckets: number, alpha = 0.3, beta = 0.1): number[] {
  const n = data.length;
  if (n < 2) return new Array(forecastBuckets).fill(data[0] ?? 0);
  let level = data[0];
  let trend = data[1] - data[0];
  for (let i = 1; i < n; i++) {
    const prevLevel = level;
    level = alpha * data[i] + (1 - alpha) * (prevLevel + trend);
    trend = beta * (level - prevLevel) + (1 - beta) * trend;
  }
  const forecast: number[] = [];
  for (let i = 1; i <= forecastBuckets; i++) forecast.push(Math.max(0, level + i * trend));
  return forecast;
}

// ─── Triple Exponential Smoothing (Holt-Winters Seasonal / Additive) ───
export function tripleExpSmoothingForecast(data: number[], forecastBuckets: number, seasonLength?: number, alpha = 0.3, beta = 0.1, gamma = 0.3): number[] {
  const n = data.length;
  if (n < 4) return holtWintersForecast(data, forecastBuckets, alpha, beta);
  const m = seasonLength ?? detectSeasonLength(data);
  if (m < 2 || n < 2 * m) return holtWintersForecast(data, forecastBuckets, alpha, beta);
  let level = data.slice(0, m).reduce((a, b) => a + b, 0) / m;
  let trend2 = 0;
  for (let i = 0; i < m; i++) trend2 += (data[m + i] - data[i]) / m;
  trend2 /= m;
  const seasonal: number[] = new Array(n + forecastBuckets).fill(0);
  for (let i = 0; i < m; i++) seasonal[i] = data[i] - level;
  for (let i = m; i < n; i++) {
    const prevLevel = level;
    level = alpha * (data[i] - seasonal[i - m]) + (1 - alpha) * (prevLevel + trend2);
    trend2 = beta * (level - prevLevel) + (1 - beta) * trend2;
    seasonal[i] = gamma * (data[i] - level) + (1 - gamma) * seasonal[i - m];
  }
  const forecast: number[] = [];
  for (let i = 1; i <= forecastBuckets; i++) {
    const seasonIdx = n - m + ((i - 1) % m);
    forecast.push(Math.max(0, level + i * trend2 + seasonal[seasonIdx]));
  }
  return forecast;
}

// ─── Prophet-style forecast ───
export function prophetForecast(data: number[], forecastBuckets: number): number[] {
  const n = data.length;
  if (n < 4) return linearForecast(data, forecastBuckets);
  const numChangepoints = Math.min(Math.max(2, Math.floor(n / 10)), 25);
  const cpIndices: number[] = [];
  for (let i = 1; i <= numChangepoints; i++) cpIndices.push(Math.round((i / (numChangepoints + 1)) * n * 0.8));
  const trendArr = fitPiecewiseTrend(data, cpIndices);
  const detrended = data.map((v, i) => v - trendArr[i]);
  const seasonality = fitFourierSeasonality(detrended, n + forecastBuckets);
  const lastSlope = n >= 2 ? (trendArr[n - 1] - trendArr[n - 2]) : 0;
  const lastLevel = trendArr[n - 1];
  const forecast: number[] = [];
  for (let i = 0; i < forecastBuckets; i++) forecast.push(Math.max(0, lastLevel + lastSlope * (i + 1) + seasonality[n + i]));
  return forecast;
}

function fitPiecewiseTrend(data: number[], cpIndices: number[]): number[] {
  const n = data.length;
  const breakpoints = [0, ...cpIndices, n - 1];
  const trendArr: number[] = new Array(n).fill(0);
  for (let seg = 0; seg < breakpoints.length - 1; seg++) {
    const start = breakpoints[seg]; const end = breakpoints[seg + 1];
    if (end <= start) continue;
    for (let i = start; i <= end; i++) trendArr[i] = data[start] + ((i - start) / (end - start)) * (data[end] - data[start]);
  }
  const smoothed: number[] = [...trendArr];
  const windowSize = Math.max(3, Math.floor(n / 20));
  for (let i = 0; i < n; i++) {
    let sum = 0, count = 0;
    for (let j = Math.max(0, i - windowSize); j <= Math.min(n - 1, i + windowSize); j++) { sum += trendArr[j]; count++; }
    smoothed[i] = sum / count;
  }
  return smoothed;
}

function fitFourierSeasonality(detrended: number[], totalLength: number): number[] {
  const n = detrended.length;
  const period = detectSeasonLength(detrended) || Math.min(n, 24);
  const numHarmonics = Math.min(4, Math.floor(period / 2));
  const coeffs: { a: number; b: number; freq: number }[] = [];
  for (let h = 1; h <= numHarmonics; h++) {
    const freq = (2 * Math.PI * h) / period;
    let sumCos = 0, sumSin = 0;
    for (let i = 0; i < n; i++) { sumCos += detrended[i] * Math.cos(freq * i); sumSin += detrended[i] * Math.sin(freq * i); }
    coeffs.push({ a: (2 * sumCos) / n, b: (2 * sumSin) / n, freq });
  }
  const seasonality: number[] = new Array(totalLength).fill(0);
  for (let i = 0; i < totalLength; i++) { for (const { a, b, freq } of coeffs) seasonality[i] += a * Math.cos(freq * i) + b * Math.sin(freq * i); }
  return seasonality;
}

// ─── ARIMA(p, d, q) ───
export function arimaForecast(data: number[], forecastBuckets: number, p = 5, d = 1, q = 2): number[] {
  const n = data.length;
  if (n < p + d + 2) return linearForecast(data, forecastBuckets);
  let diffed = [...data];
  const diffHistory: number[][] = [];
  for (let dd = 0; dd < d; dd++) {
    diffHistory.push([...diffed]);
    const newDiff: number[] = [];
    for (let i = 1; i < diffed.length; i++) newDiff.push(diffed[i] - diffed[i - 1]);
    diffed = newDiff;
  }
  const arCoeffs = fitAR(diffed, p);
  const residuals: number[] = new Array(diffed.length).fill(0);
  for (let i = p; i < diffed.length; i++) {
    let predicted = 0;
    for (let j = 0; j < p; j++) predicted += arCoeffs[j] * diffed[i - j - 1];
    residuals[i] = diffed[i] - predicted;
  }
  const maCoeffs = fitMA(residuals, q);
  const extended = [...diffed];
  const extResiduals = [...residuals];
  for (let i = 0; i < forecastBuckets; i++) {
    let fc = 0;
    for (let j = 0; j < p; j++) { const idx = extended.length - j - 1; if (idx >= 0) fc += arCoeffs[j] * extended[idx]; }
    for (let j = 0; j < q; j++) { const idx = extResiduals.length - j - 1; if (idx >= 0) fc += maCoeffs[j] * extResiduals[idx]; }
    extended.push(fc); extResiduals.push(0);
  }
  let result = extended.slice(diffed.length);
  for (let dd = d - 1; dd >= 0; dd--) {
    const prev = diffHistory[dd];
    const integrated: number[] = [];
    let lastVal = prev[prev.length - 1];
    for (let i = 0; i < result.length; i++) { lastVal += result[i]; integrated.push(lastVal); }
    result = integrated;
  }
  return result.map((v) => Math.max(0, v));
}

// ─── SARIMA ───
export function sarimaForecast(data: number[], forecastBuckets: number, p = 3, d = 1, q = 1, P = 1, D = 1, Q = 1, m?: number): number[] {
  const n = data.length;
  const season = m ?? detectSeasonLength(data);
  if (n < season * 2 + p + d) return arimaForecast(data, forecastBuckets, p, d, q);
  let diffed = [...data];
  const sDiffHistory: number[][] = [];
  for (let dd = 0; dd < D; dd++) {
    sDiffHistory.push([...diffed]);
    const newDiff: number[] = [];
    for (let i = season; i < diffed.length; i++) newDiff.push(diffed[i] - diffed[i - season]);
    diffed = newDiff;
  }
  const rDiffHistory: number[][] = [];
  for (let dd = 0; dd < d; dd++) {
    rDiffHistory.push([...diffed]);
    const newDiff: number[] = [];
    for (let i = 1; i < diffed.length; i++) newDiff.push(diffed[i] - diffed[i - 1]);
    diffed = newDiff;
  }
  const arCoeffs = fitAR(diffed, p);
  const sarCoeffs = fitSeasonalAR(diffed, P, season);
  const residuals: number[] = new Array(diffed.length).fill(0);
  const startIdx = Math.max(p, P * season);
  for (let i = startIdx; i < diffed.length; i++) {
    let predicted = 0;
    for (let j = 0; j < p; j++) predicted += arCoeffs[j] * diffed[i - j - 1];
    for (let j = 0; j < P; j++) { const idx = i - (j + 1) * season; if (idx >= 0) predicted += sarCoeffs[j] * diffed[idx]; }
    residuals[i] = diffed[i] - predicted;
  }
  const maCoeffs = fitMA(residuals, q);
  const smaCoeffs = fitSeasonalMA(residuals, Q, season);
  const extended = [...diffed];
  const extResiduals = [...residuals];
  for (let i = 0; i < forecastBuckets; i++) {
    let fc = 0;
    for (let j = 0; j < p; j++) { const idx = extended.length - j - 1; if (idx >= 0) fc += arCoeffs[j] * extended[idx]; }
    for (let j = 0; j < P; j++) { const idx = extended.length - (j + 1) * season; if (idx >= 0) fc += sarCoeffs[j] * extended[idx]; }
    for (let j = 0; j < q; j++) { const idx = extResiduals.length - j - 1; if (idx >= 0) fc += maCoeffs[j] * extResiduals[idx]; }
    for (let j = 0; j < Q; j++) { const idx = extResiduals.length - (j + 1) * season; if (idx >= 0) fc += smaCoeffs[j] * extResiduals[idx]; }
    extended.push(fc); extResiduals.push(0);
  }
  let result = extended.slice(diffed.length);
  for (let dd = d - 1; dd >= 0; dd--) {
    const prev = rDiffHistory[dd];
    const integrated: number[] = [];
    let lastVal = prev[prev.length - 1];
    for (let i = 0; i < result.length; i++) { lastVal += result[i]; integrated.push(lastVal); }
    result = integrated;
  }
  for (let dd = D - 1; dd >= 0; dd--) {
    const prev = sDiffHistory[dd];
    const integrated: number[] = [];
    for (let i = 0; i < result.length; i++) {
      const base = i < season ? prev[prev.length - season + i] : integrated[i - season];
      integrated.push(base + result[i]);
    }
    result = integrated;
  }
  return result.map((v) => Math.max(0, v));
}

function detectSeasonLength(data: number[]): number {
  const n = data.length;
  if (n < 8) return 0;
  const mean = data.reduce((a, b) => a + b, 0) / n;
  const centered = data.map((v) => v - mean);
  const maxLag = Math.floor(n / 2);
  const acf: number[] = [];
  const variance = centered.reduce((a, v) => a + v * v, 0);
  if (variance === 0) return 0;
  for (let lag = 0; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < n - lag; i++) sum += centered[i] * centered[i + lag];
    acf.push(sum / variance);
  }
  let bestLag = 0, bestVal = -Infinity;
  for (let lag = 2; lag < acf.length; lag++) {
    if (acf[lag] > bestVal && acf[lag] > acf[lag - 1] && (lag === acf.length - 1 || acf[lag] >= acf[lag + 1])) {
      bestVal = acf[lag]; bestLag = lag; break;
    }
  }
  return bestVal > 0.1 ? bestLag : Math.min(24, Math.floor(n / 4));
}

function fitAR(data: number[], order: number): number[] {
  const n = data.length;
  if (n <= order) return new Array(order).fill(0);
  const mean = data.reduce((a, b) => a + b, 0) / n;
  const centered = data.map((v) => v - mean);
  const r: number[] = new Array(order + 1).fill(0);
  for (let lag = 0; lag <= order; lag++) { for (let i = 0; i < n - lag; i++) r[lag] += centered[i] * centered[i + lag]; r[lag] /= n; }
  if (r[0] === 0) return new Array(order).fill(0);
  const coeffs: number[] = new Array(order).fill(0);
  const prevCoeffs: number[] = new Array(order).fill(0);
  coeffs[0] = r[1] / r[0];
  let err = r[0] * (1 - coeffs[0] * coeffs[0]);
  for (let m = 1; m < order; m++) {
    let lambda = r[m + 1];
    for (let j = 0; j < m; j++) lambda -= coeffs[j] * r[m - j];
    if (Math.abs(err) < 1e-12) break;
    const k = lambda / err;
    for (let j = 0; j < m; j++) prevCoeffs[j] = coeffs[j];
    coeffs[m] = k;
    for (let j = 0; j < m; j++) coeffs[j] = prevCoeffs[j] - k * prevCoeffs[m - 1 - j];
    err *= 1 - k * k;
    if (err <= 0) break;
  }
  return coeffs;
}

function fitSeasonalAR(data: number[], order: number, season: number): number[] {
  const n = data.length;
  if (n <= order * season) return new Array(order).fill(0);
  const mean = data.reduce((a, b) => a + b, 0) / n;
  const centered = data.map((v) => v - mean);
  const coeffs: number[] = [];
  for (let j = 0; j < order; j++) {
    const lag = (j + 1) * season;
    if (lag >= n) { coeffs.push(0); continue; }
    let num = 0, den = 0;
    for (let i = lag; i < n; i++) { num += centered[i] * centered[i - lag]; den += centered[i - lag] * centered[i - lag]; }
    coeffs.push(den !== 0 ? num / den : 0);
  }
  return coeffs;
}

function fitMA(residuals: number[], order: number): number[] {
  const n = residuals.length;
  if (n <= order) return new Array(order).fill(0);
  const mean = residuals.reduce((a, b) => a + b, 0) / n;
  const centered = residuals.map((v) => v - mean);
  let r0 = 0;
  for (let i = 0; i < n; i++) r0 += centered[i] * centered[i];
  if (r0 === 0) return new Array(order).fill(0);
  const coeffs: number[] = [];
  for (let lag = 1; lag <= order; lag++) {
    let rk = 0;
    for (let i = lag; i < n; i++) rk += centered[i] * centered[i - lag];
    coeffs.push(Math.max(-0.9, Math.min(0.9, rk / r0)));
  }
  return coeffs;
}

function fitSeasonalMA(residuals: number[], order: number, season: number): number[] {
  const n = residuals.length;
  if (n <= order * season) return new Array(order).fill(0);
  const mean = residuals.reduce((a, b) => a + b, 0) / n;
  const centered = residuals.map((v) => v - mean);
  let r0 = 0;
  for (let i = 0; i < n; i++) r0 += centered[i] * centered[i];
  if (r0 === 0) return new Array(order).fill(0);
  const coeffs: number[] = [];
  for (let j = 0; j < order; j++) {
    const lag = (j + 1) * season;
    if (lag >= n) { coeffs.push(0); continue; }
    let rk = 0;
    for (let i = lag; i < n; i++) rk += centered[i] * centered[i - lag];
    coeffs.push(Math.max(-0.9, Math.min(0.9, rk / r0)));
  }
  return coeffs;
}

export function confidenceBand(data: number[], forecast: number[]): { upper: number[]; lower: number[] } {
  const n = data.length;
  if (n < 2) return { upper: forecast, lower: forecast };
  const mean = data.reduce((a, b) => a + b, 0) / n;
  const variance = data.reduce((a, v) => a + (v - mean) ** 2, 0) / n;
  const std = Math.sqrt(variance);
  return {
    upper: forecast.map((v, i) => v + std * (1 + 0.1 * i)),
    lower: forecast.map((v, i) => Math.max(0, v - std * (1 + 0.1 * i))),
  };
}

export function capForecast(values: number[], maxValue?: number): number[] {
  if (maxValue === undefined) return values;
  return values.map(value => Math.max(0, Math.min(maxValue, value)));
}

export interface ForecastModalProps {
  label: string;
  sparkline: number[];
  color?: string;
  maxValue?: number;
  valueSuffix?: string;
  fromMs: number;
  toMs: number;
  onClose: () => void;
  getRequeryData: (analyzeDays: number, datapointMinutes: number) => Promise<number[] | { values: number[]; startMs: number; endMs: number }>;
}

export type ForecastMethod = "linear" | "holt-winters" | "triple-exp" | "prophet" | "arima" | "sarima";

const ANALYZE_OPTIONS = [7, 14, 30, 60, 90];
const DATAPOINT_OPTIONS = [15, 30, 60, 720, 1440];
const FORECAST_OPTIONS = [7, 14, 30];
const BUCKET_OFFSET_OPTIONS = [0, 1, 2, 3, 4, 5];
const DEFAULT_ANALYZE_DAYS = 30;
const DEFAULT_DATAPOINTS = 15;
const DEFAULT_FORECAST_DAYS = 7;

function datapointLabel(minutes: number): string {
  if (minutes >= 1440) return "1 day";
  if (minutes >= 60) return `${minutes / 60} hr`;
  return `${minutes} min`;
}

function formatAxisValue(v: number, suffix = ""): string {
  if (suffix === "/active session-min") return `${new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4, useGrouping: false }).format(v)}${suffix}`;
  let formatted: string;
  if (v >= 1_000_000) formatted = `${(v / 1_000_000).toFixed(1)}M`;
  else if (v >= 1_000) formatted = `${(v / 1_000).toFixed(1)}k`;
  else if (v >= 10) formatted = v.toFixed(0);
  else if (v >= 1) formatted = v.toFixed(1);
  else formatted = v.toFixed(2);
  return `${formatted}${suffix}`;
}

function formatDate(ts: number, short = false): string {
  const d = new Date(ts);
  if (short) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
}

// Kept for reference but no longer used — replaced by FmSelect below
const SELECT_STYLE: React.CSSProperties = {
  background: "#1a1e38", color: "#fff", border: "1px solid rgba(128,128,128,0.4)", borderRadius: 6,
  padding: "4px 8px", fontSize: 12, cursor: "pointer", appearance: "none", WebkitAppearance: "none",
  paddingRight: 24,
  backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath fill='%23ffffff' d='M3 5l3 3 3-3'/%3E%3C/svg%3E")`,
  backgroundRepeat: "no-repeat", backgroundPosition: "right 6px center",
};

function FmSelect<T extends string | number>({ value, onChange, options }: {
  value: T; onChange: (val: T) => void; options: { value: T; label: string }[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);
  const selected = options.find((o) => o.value === value);
  return (
    <div ref={ref} style={{ position: "relative", display: "inline-block" }}>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{ background: "#1a1e38", color: "#fff", border: "1px solid rgba(128,128,128,0.4)", borderRadius: 6, padding: "4px 10px 4px 8px", fontSize: 12, cursor: "pointer", display: "flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}
      >
        <span>{selected?.label ?? String(value)}</span>
        <span style={{ fontSize: 8, opacity: 0.5 }}>{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div style={{ position: "absolute", top: "calc(100% + 4px)", left: 0, background: "#0f1422", border: "1px solid rgba(69,137,255,0.25)", borderRadius: 8, padding: 4, zIndex: 10000, boxShadow: "0 8px 32px rgba(0,0,0,0.7)", minWidth: "100%" }}>
          {options.map((o) => (
            <button key={String(o.value)} onClick={() => { onChange(o.value); setOpen(false); }}
              style={{ display: "block", width: "100%", padding: "6px 10px", background: o.value === value ? "rgba(69,137,255,0.15)" : "transparent", border: "none", borderRadius: 6, color: o.value === value ? "#7ab4ff" : "rgba(255,255,255,0.82)", fontSize: 12, fontWeight: o.value === value ? 600 : 400, cursor: "pointer", textAlign: "left", whiteSpace: "nowrap" }}
            >{o.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

export function ForecastModal({ label, sparkline, color = "#4589FF", maxValue, valueSuffix, onClose, getRequeryData }: ForecastModalProps) {
  const [fmPos, setFmPos] = useState(() => ({ x: Math.max(20, window.innerWidth / 2 - 500), y: Math.max(20, window.innerHeight / 2 - 280) }));
  const [fmSizeW, setFmSizeW] = useState(0);
  const [fmSizeH, setFmSizeH] = useState(0);
  const fmDragRef = useRef<{ startX: number; startY: number; startL: number; startT: number } | null>(null);
  const fmRzRef = useRef<{ startX: number; startY: number; startW: number; startH: number; mode: "w" | "h" | "wh" } | null>(null);
  const fmContRef = useRef<HTMLDivElement>(null);
  const [chartWidth, setChartWidth] = useState(900);
  useEffect(() => {
    if (!fmContRef.current) return;
    const observer = new ResizeObserver(entries => {
      setChartWidth(Math.max(260, Math.floor(entries[0].contentRect.width)));
    });
    observer.observe(fmContRef.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (fmDragRef.current) { const { startX, startY, startL, startT } = fmDragRef.current; setFmPos({ x: startL + (e.clientX - startX), y: startT + (e.clientY - startY) }); }
      if (fmRzRef.current) { const { mode, startX, startY, startW, startH } = fmRzRef.current; if (mode === "w" || mode === "wh") setFmSizeW(Math.max(600, startW + (e.clientX - startX))); if (mode === "h" || mode === "wh") setFmSizeH(Math.max(400, startH + (e.clientY - startY))); }
    };
    const onUp = () => { fmDragRef.current = null; fmRzRef.current = null; };
    window.addEventListener("mousemove", onMove); window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);
  const [method, setMethod] = useState<ForecastMethod>("prophet");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [pendingAnalyzeDays, setPendingAnalyzeDays] = useState(DEFAULT_ANALYZE_DAYS);
  const [pendingDatapoints, setPendingDatapoints] = useState(DEFAULT_DATAPOINTS);
  const [pendingForecastDays, setPendingForecastDays] = useState(DEFAULT_FORECAST_DAYS);
  const [pendingBucketOffset, setPendingBucketOffset] = useState(0);
  const [appliedAnalyzeDays, setAppliedAnalyzeDays] = useState(DEFAULT_ANALYZE_DAYS);
  const [appliedDatapoints, setAppliedDatapoints] = useState(DEFAULT_DATAPOINTS);
  const [appliedForecastDays, setAppliedForecastDays] = useState(DEFAULT_FORECAST_DAYS);
  const [appliedBucketOffset, setAppliedBucketOffset] = useState(0);
  const [activeSparkline, setActiveSparkline] = useState<number[]>(sparkline);
  const [historyWindow, setHistoryWindow] = useState<{ startMs: number; endMs: number } | null>(null);
  const [isRequerying, setIsRequerying] = useState(false);
  const [requeryError, setRequeryError] = useState<string | null>(null);

  const isDirty = pendingAnalyzeDays !== appliedAnalyzeDays || pendingDatapoints !== appliedDatapoints || pendingForecastDays !== appliedForecastDays || pendingBucketOffset !== appliedBucketOffset;

  useEffect(() => {
    setIsRequerying(true);
    setRequeryError(null);
    let active = true;
    getRequeryData(DEFAULT_ANALYZE_DAYS, DEFAULT_DATAPOINTS)
      .then((data) => {
        const values = Array.isArray(data) ? data : data.values;
        if (!values.length) throw new Error("No history returned.");
        if (active) { setActiveSparkline(values); setHistoryWindow(Array.isArray(data) ? null : data); }
      })
      .catch((error: unknown) => { if (active) setRequeryError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (active) setIsRequerying(false); });
    return () => { active = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleApply = useCallback(async () => {
    const needsRequery = pendingAnalyzeDays !== appliedAnalyzeDays || pendingDatapoints !== appliedDatapoints;
    if (needsRequery) {
      setIsRequerying(true);
      setRequeryError(null);
      try {
        const data = await getRequeryData(pendingAnalyzeDays, pendingDatapoints);
        const values = Array.isArray(data) ? data : data.values;
        if (!values.length) throw new Error("No history returned.");
        setActiveSparkline(values);
        setHistoryWindow(Array.isArray(data) ? null : data);
      } catch (error) {
        setRequeryError(`Requery failed: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      finally { setIsRequerying(false); }
    }
    setAppliedAnalyzeDays(pendingAnalyzeDays);
    setAppliedDatapoints(pendingDatapoints);
    setAppliedForecastDays(pendingForecastDays);
    setAppliedBucketOffset(pendingBucketOffset);
    setHoverIdx(null);
  }, [pendingAnalyzeDays, pendingDatapoints, pendingForecastDays, pendingBucketOffset, appliedAnalyzeDays, appliedDatapoints, getRequeryData]);

  const activeToMs = historyWindow?.endMs ?? Date.now();
  const activeFromMs = historyWindow?.startMs ?? activeToMs - appliedAnalyzeDays * 24 * 3600 * 1000;
  const duration = activeToMs - activeFromMs;
  const { history: historicalData, bucketMs, excludedLeadingPoints, excludedPoints, interpolatedPoints, forecastBuckets } = useMemo(
    () => prepareForecastHistory(activeSparkline, appliedBucketOffset, duration, appliedForecastDays * 24 * 3600 * 1000, appliedDatapoints * 60000),
    [activeSparkline, appliedBucketOffset, duration, appliedForecastDays, appliedDatapoints],
  );
  const chartStartMs = activeFromMs + excludedLeadingPoints * bucketMs;

  const forecastData = useMemo(() => {
    if (historicalData.length < 2) return [];
    let forecast: number[];
    switch (method) {
      case "linear": forecast = linearForecast(historicalData, forecastBuckets); break;
      case "holt-winters": forecast = holtWintersForecast(historicalData, forecastBuckets); break;
      case "triple-exp": forecast = tripleExpSmoothingForecast(historicalData, forecastBuckets); break;
      case "prophet": forecast = prophetForecast(historicalData, forecastBuckets); break;
      case "arima": forecast = arimaForecast(historicalData, forecastBuckets); break;
      case "sarima": forecast = sarimaForecast(historicalData, forecastBuckets); break;
      default: forecast = holtWintersForecast(historicalData, forecastBuckets); break;
    }
    return capForecast(forecast, maxValue);
  }, [historicalData, method, forecastBuckets, maxValue]);

  const confidence = useMemo(() => {
    const band = confidenceBand(historicalData, forecastData);
    if (maxValue === undefined) return band;
    return {
      upper: band.upper.map(value => Math.max(0, Math.min(maxValue, value))),
      lower: band.lower.map(value => Math.max(0, Math.min(maxValue, value))),
    };
  }, [historicalData, forecastData, maxValue]);

  const confidenceScore = useMemo(() => {
    const n = historicalData.length;
    if (n < 3) return null;
    const mean = historicalData.reduce((a, b) => a + b, 0) / n;
    if (mean === 0) return null;
    const std = Math.sqrt(historicalData.reduce((a, v) => a + (v - mean) ** 2, 0) / n);
    return Math.round(Math.max(40, Math.min(98, (1 - Math.min(1, (std / Math.abs(mean)) * 1.5)) * 100)));
  }, [historicalData]);

  const totalPoints = historicalData.length + forecastData.length;
  const MARGIN = { top: 40, right: 60, bottom: 60, left: 70 };
  const W = chartWidth; const H = 400;
  const plotW = W - MARGIN.left - MARGIN.right;
  const plotH = H - MARGIN.top - MARGIN.bottom;
  const yMin = 0;
  const yMax = (() => {
    const vals = [...historicalData, ...forecastData].filter(isFinite).sort((a, b) => a - b);
    if (!vals.length) return 1;
    const p95 = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.95))];
    // Cap at p95*2.5 so a runaway forecast spike doesn't crush historical data at the bottom
    const dynamicMax = Math.max(Math.min(vals[vals.length - 1], Math.max(p95 * 2.5, 0.001)) * 1.15, 0.001);
    return maxValue === undefined ? dynamicMax : Math.min(maxValue, dynamicMax);
  })();
  const yRange = yMax - yMin || 1;
  const xScale = (i: number) => MARGIN.left + (totalPoints > 1 ? (i / (totalPoints - 1)) * plotW : 0);
  const yScale = (v: number) => MARGIN.top + plotH - ((v - yMin) / yRange) * plotH;

  const timeLabels = useMemo(() => {
    if (totalPoints < 2) return [];
    const labels: { x: number; text: string }[] = [];
    const labelCount = Math.min(12, totalPoints, Math.max(2, Math.floor(plotW / 70)));
    const step = Math.max(1, Math.ceil(totalPoints / labelCount));
    const totalDuration = duration + appliedForecastDays * 24 * 3600 * 1000;
    for (let i = 0; i < totalPoints; i += step) labels.push({ x: xScale(i), text: formatDate(chartStartMs + i * bucketMs, totalDuration > 5 * 24 * 3600 * 1000) });
    return labels;
  }, [totalPoints, chartStartMs, bucketMs, duration, appliedForecastDays, chartWidth]);

  const yTicks = useMemo(() => {
    const ticks: { y: number; value: number }[] = [];
    for (let i = 0; i <= 6; i++) { const value = yMin + (yRange * i) / 6; ticks.push({ y: yScale(value), value }); }
    return ticks;
  }, [yMin, yRange]);

  const historicalPath = historicalData.map((v, i) => `${i === 0 ? "M" : "L"}${xScale(i).toFixed(1)},${yScale(v).toFixed(1)}`).join(" ");
  const forecastPath = forecastData.map((v, i) => `${i === 0 ? "M" : "L"}${xScale(historicalData.length + i).toFixed(1)},${yScale(v).toFixed(1)}`).join(" ");
  const connectionPath = historicalData.length > 0 && forecastData.length > 0
    ? `M${xScale(historicalData.length - 1).toFixed(1)},${yScale(historicalData[historicalData.length - 1]).toFixed(1)} L${xScale(historicalData.length).toFixed(1)},${yScale(forecastData[0]).toFixed(1)}` : "";
  const confidencePoly = useMemo(() => {
    if (confidence.upper.length === 0) return "";
    const upper = confidence.upper.map((v, i) => `${xScale(historicalData.length + i).toFixed(1)},${yScale(v).toFixed(1)}`);
    const lower = [...confidence.lower].reverse().map((v, i) => `${xScale(historicalData.length + confidence.lower.length - 1 - i).toFixed(1)},${yScale(v).toFixed(1)}`);
    return [...upper, ...lower].join(" ");
  }, [confidence, historicalData.length, chartWidth]);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const idx = Math.round(((e.clientX - rect.left - MARGIN.left) / plotW) * (totalPoints - 1));
    setHoverIdx(Math.max(0, Math.min(totalPoints - 1, idx)));
  };
  const hoverValue = hoverIdx !== null ? (hoverIdx < historicalData.length ? historicalData[hoverIdx] : forecastData[hoverIdx - historicalData.length]) : null;
  const hoverTs = hoverIdx !== null ? chartStartMs + hoverIdx * bucketMs : null;
  const isForecastPoint = hoverIdx !== null && hoverIdx >= historicalData.length;
  const nowX = historicalData.length > 0 && forecastData.length > 0 ? xScale(historicalData.length + excludedPoints) : historicalData.length > 0 ? xScale(historicalData.length - 1) : null;

  const exportForecastPdf = () => {
    const w = window.open("", "_blank");
    if (!w) return;
    const fmtV = (v: number) => escapeHtml(formatAxisValue(v, valueSuffix));
    const currentVal = historicalData.length > 0 ? historicalData[historicalData.length - 1] : null;
    const projectedVal = forecastData.length > 0 ? forecastData[forecastData.length - 1] : null;
    const rows = [
      { lbl: "Historical data points", val: String(historicalData.length) },
      { lbl: excludedPoints > 0 ? "Last included value" : "Current value", val: currentVal != null ? fmtV(currentVal) : "N/A" },
      { lbl: "Boundary buckets excluded", val: `first ${excludedLeadingPoints}, trailing ${excludedPoints}` },
      ...(interpolatedPoints > 0 ? [{ lbl: "Interior missing buckets interpolated", val: String(interpolatedPoints) }] : []),
      { lbl: `${appliedForecastDays}-day projection`, val: projectedVal != null ? fmtV(projectedVal) : "N/A" },
      { lbl: "Forecast confidence", val: confidenceScore != null ? `${confidenceScore}%` : "N/A" },
      { lbl: "Forecast method", val: method },
      { lbl: "Analysis period", val: `${appliedAnalyzeDays} days` },
      { lbl: "Data interval", val: datapointLabel(appliedDatapoints) },
      { lbl: "Bucket offset", val: `${appliedBucketOffset} ${appliedBucketOffset === 1 ? "bucket" : "buckets"}` },
      { lbl: "Forecast horizon", val: `${appliedForecastDays} days` },
    ].map(r => `<div style="display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid #2a2e4a"><span style="color:#9ca3af">${r.lbl}</span><strong>${r.val}</strong></div>`).join("");
    const safeLabel = escapeHtml(label);
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Forecast — ${safeLabel}</title><style>*{margin:0;padding:0;box-sizing:border-box}body{background:#0f1221;color:#e8eaf0;font-family:'Segoe UI',system-ui,sans-serif;padding:32px;font-size:13px}h1{font-size:20px;margin-bottom:4px}.sub{color:#6b7280;font-size:12px;margin-bottom:20px}.content{margin-bottom:16px}strong{color:#e8eaf0}@media print{body{background:#fff;color:#111}strong{color:#111}@page{margin:1cm}}</style></head><body><h1>📈 ${safeLabel} — ${appliedForecastDays}-Day Forecast</h1><div class="sub">Generated ${new Date().toLocaleString()}</div><div class="content">${rows}</div></body></html>`;
    w.document.write(html);
    w.document.close();
    setTimeout(() => w.print(), 400);
  };

  return (
    <PopupWindow ref={fmContRef} style={{ position: "fixed", left: fmPos.x, top: fmPos.y, zIndex: 99999, background: "rgba(20,24,46,0.97)", borderRadius: 12, padding: "24px 32px", width: fmSizeW > 0 ? fmSizeW : Math.min(Math.max(900 + 64, 964), window.innerWidth - 40), ...(fmSizeH > 0 ? { height: fmSizeH, overflow: "hidden", display: "flex", flexDirection: "column" } : { overflow: "auto", maxHeight: "90vh" }), boxShadow: "0 8px 40px rgba(0,0,0,0.5)", border: "1px solid rgba(128,128,128,0.2)", userSelect: "none" }}>
      <div onMouseDown={(e) => { if ((e.target as HTMLElement).closest("button") || (e.target as HTMLElement).closest("select")) return; fmDragRef.current = { startX: e.clientX, startY: e.clientY, startL: fmPos.x, startT: fmPos.y }; }} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, cursor: "move" }}>
        <div>
          <h2 style={{ margin: 0, color: "#fff", fontSize: 18, fontWeight: 700 }}>{label} — {appliedForecastDays}-Day Forecast</h2>
          <span style={{ fontSize: 12, color: "rgba(255,255,255,0.5)" }}>{formatDate(chartStartMs)} → {formatDate(activeToMs + appliedForecastDays * 24 * 3600 * 1000)}</span>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <FmSelect<ForecastMethod>
              value={method} onChange={setMethod}
              options={[
                { value: "holt-winters", label: "Holt-Winters" },
                { value: "triple-exp", label: "Triple Exp. Smoothing" },
                { value: "prophet", label: "Prophet" },
                { value: "arima", label: "ARIMA" },
                { value: "sarima", label: "SARIMA" },
                { value: "linear", label: "Linear Regression" },
              ]}
            />
            <button onClick={exportForecastPdf} disabled={isRequerying || historicalData.length === 0} style={{ background: "rgba(69,137,255,0.15)", color: "#4589FF", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 6, padding: "6px 14px", fontSize: 13, cursor: "pointer", fontWeight: 600 }}>
              📄 PDF
            </button>
            <PopupCloseButton onClick={onClose} style={{ background: "rgba(128,128,128,0.2)", color: "#fff", border: "1px solid rgba(128,128,128,0.3)", borderRadius: 6, padding: "6px 14px", fontSize: 13, cursor: "pointer", fontWeight: 600 }}>✕ Close</PopupCloseButton>
          </div>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, marginBottom: 14, padding: "8px 12px", background: "rgba(255,255,255,0.04)", borderRadius: 6, border: "1px solid rgba(128,128,128,0.12)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: 11, color: "rgba(255,255,255,0.5)" }}>Analyze</span>
            <FmSelect<number>
              value={pendingAnalyzeDays} onChange={setPendingAnalyzeDays}
              options={ANALYZE_OPTIONS.map((d) => ({ value: d, label: `${d} days` }))}
            />
          </div>
          <div style={{ width: 1, height: 20, background: "rgba(128,128,128,0.25)" }} />
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: 11, color: "rgba(255,255,255,0.5)" }}>Datapoints</span>
            <FmSelect<number>
              value={pendingDatapoints} onChange={setPendingDatapoints}
              options={DATAPOINT_OPTIONS.map((m) => ({ value: m, label: datapointLabel(m) }))}
            />
          </div>
          <div style={{ width: 1, height: 20, background: "rgba(128,128,128,0.25)" }} />
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: 11, color: "rgba(255,255,255,0.5)" }}>Forecast</span>
            <FmSelect<number>
              value={pendingForecastDays} onChange={setPendingForecastDays}
              options={FORECAST_OPTIONS.map((d) => ({ value: d, label: `${d} days` }))}
            />
          </div>
          <div style={{ width: 1, height: 20, background: "rgba(128,128,128,0.25)" }} />
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ fontSize: 11, color: "rgba(255,255,255,0.5)" }}>Bucket offset</span>
            <FmSelect<number>
              value={pendingBucketOffset} onChange={setPendingBucketOffset}
              options={BUCKET_OFFSET_OPTIONS.map((n) => ({ value: n, label: n === 0 ? "None" : `${n}` }))}
            />
          </div>
          {isDirty && <button onClick={handleApply} disabled={isRequerying} style={{ marginLeft: 4, background: isRequerying ? "rgba(69,137,255,0.3)" : "rgba(69,137,255,0.85)", color: "#fff", border: "1px solid rgba(69,137,255,0.6)", borderRadius: 6, padding: "5px 16px", fontSize: 12, cursor: isRequerying ? "not-allowed" : "pointer", fontWeight: 600 }}>{isRequerying ? "Loading…" : "Apply"}</button>}
          {requeryError && <span style={{ fontSize: 11, color: "#FF9040", marginLeft: 4 }}>{requeryError}</span>}
        </div>
        {(excludedLeadingPoints > 0 || excludedPoints > 0 || interpolatedPoints > 0) && <div role="note" style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", marginBottom: 6 }}>
          Forecast fitting excludes {excludedLeadingPoints} leading bucket{excludedLeadingPoints === 1 ? "" : "s"} and {excludedPoints} trailing bucket{excludedPoints === 1 ? "" : "s"} to reduce partial-period effects.
          {appliedBucketOffset > 0 && ` Bucket offset adds ${appliedBucketOffset} further trailing bucket${appliedBucketOffset === 1 ? "" : "s"}.`}
          {interpolatedPoints > 0 && ` ${interpolatedPoints} missing interior bucket${interpolatedPoints === 1 ? " was" : "s were"} linearly interpolated to preserve time spacing.`}
        </div>}
        {!isRequerying && historicalData.length < 2 && <div role="alert" style={{ fontSize: 12, color: "#FF9040", marginBottom: 6 }}>Not enough historical data to forecast. Reduce the bucket offset or choose a longer analysis period.</div>}
        <div style={{ position: "relative" }}>
          {isRequerying && <div style={{ position: "absolute", inset: 0, background: "rgba(20,24,46,0.7)", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 6, zIndex: 2 }}><LoadingSpinner message="Loading forecast data…" size="sm" /></div>}
          <svg width={W} height={H} style={{ display: "block", cursor: "crosshair" }} onMouseMove={handleMouseMove} onMouseLeave={() => setHoverIdx(null)}>
            {yTicks.map((t, i) => (<g key={i}><line x1={MARGIN.left} y1={t.y} x2={W - MARGIN.right} y2={t.y} stroke="rgba(128,128,128,0.15)" strokeWidth={1} /><text x={MARGIN.left - 8} y={t.y + 4} textAnchor="end" fill="rgba(255,255,255,0.6)" fontSize={11}>{formatAxisValue(t.value, valueSuffix)}</text></g>))}
            {timeLabels.map((l, i) => (<text key={i} x={l.x} y={H - MARGIN.bottom + 20} textAnchor="middle" fill="rgba(255,255,255,0.6)" fontSize={10}>{l.text}</text>))}
            {nowX !== null && (<><line x1={nowX} y1={MARGIN.top} x2={nowX} y2={H - MARGIN.bottom} stroke="rgba(255,255,255,0.2)" strokeDasharray="4,4" strokeWidth={1} /><text x={nowX} y={MARGIN.top - 8} textAnchor="middle" fill="rgba(255,255,255,0.4)" fontSize={10}>{historyWindow ? "History end" : "Now"}</text></>)}
            {confidencePoly && <polygon points={confidencePoly} fill={color} fillOpacity={0.08} />}
            {historicalPath && <path d={historicalPath} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />}
            {historicalData.map((v, i) => <circle key={`h-${i}`} cx={xScale(i)} cy={yScale(v)} r={historicalData.length > 60 ? 1.5 : 3} fill={color} opacity={0.8} />)}
            {connectionPath && <path d={connectionPath} fill="none" stroke={color} strokeWidth={1.5} opacity={0.6} />}
            {forecastPath && <path d={forecastPath} fill="none" stroke={color} strokeWidth={2} strokeDasharray="6,4" opacity={0.8} />}
            {forecastData.map((v, i) => <circle key={`f-${i}`} cx={xScale(historicalData.length + i)} cy={yScale(v)} r={forecastData.length > 60 ? 1.5 : 3} fill={color} opacity={0.5} />)}
            {hoverIdx !== null && hoverValue !== null && (<><line x1={xScale(hoverIdx)} y1={MARGIN.top} x2={xScale(hoverIdx)} y2={H - MARGIN.bottom} stroke="rgba(255,255,255,0.4)" strokeWidth={1} strokeDasharray="3,3" /><line x1={MARGIN.left} y1={yScale(hoverValue)} x2={W - MARGIN.right} y2={yScale(hoverValue)} stroke="rgba(255,255,255,0.2)" strokeWidth={1} strokeDasharray="3,3" /><circle cx={xScale(hoverIdx)} cy={yScale(hoverValue)} r={5} fill={isForecastPoint ? "transparent" : color} stroke={color} strokeWidth={2} /></>)}
          </svg>
        </div>
        {hoverIdx !== null && hoverValue !== null && hoverTs !== null && (
          <div style={{ marginTop: 8, display: "flex", justifyContent: "center", gap: 16, fontSize: 12, color: "rgba(255,255,255,0.8)" }}>
            <span>{formatDate(hoverTs)}</span>
            <span style={{ color, fontWeight: 700 }}>{isForecastPoint ? "Forecast: " : "Actual: "}{formatAxisValue(hoverValue, valueSuffix)}</span>
            {isForecastPoint && confidence.upper[hoverIdx - historicalData.length] != null && <span style={{ opacity: 0.5 }}>(±{formatAxisValue(confidence.upper[hoverIdx - historicalData.length] - hoverValue, valueSuffix)})</span>}
          </div>
        )}
        {confidenceScore !== null && (
          <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 10, marginTop: 12 }}>
            <span style={{ fontSize: 12, color: "rgba(255,255,255,0.45)" }}>Forecast Confidence:</span>
            <span style={{ fontSize: 14, fontWeight: 700, color: confidenceScore >= 80 ? "#0D9C29" : confidenceScore >= 60 ? "#FFC800" : "#FF9040" }}>{confidenceScore}%</span>
            <div style={{ width: 100, height: 5, borderRadius: 3, background: "rgba(128,128,128,0.2)", overflow: "hidden" }}><div style={{ height: "100%", width: `${confidenceScore}%`, borderRadius: 3, background: confidenceScore >= 80 ? "#0D9C29" : confidenceScore >= 60 ? "#FFC800" : "#FF9040", transition: "width 0.3s" }} /></div>
            <span style={{ fontSize: 11, color: "rgba(255,255,255,0.3)" }}>{confidenceScore >= 80 ? "High" : confidenceScore >= 60 ? "Moderate" : "Low"} — based on historical volatility</span>
          </div>
        )}
      <div style={{ display: "flex", gap: 24, marginTop: 16, justifyContent: "center", fontSize: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}><svg width={24} height={3}><line x1={0} y1={1.5} x2={24} y2={1.5} stroke={color} strokeWidth={2} /></svg><span style={{ color: "rgba(255,255,255,0.7)" }}>Historical ({appliedAnalyzeDays}d)</span></div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}><svg width={24} height={3}><line x1={0} y1={1.5} x2={24} y2={1.5} stroke={color} strokeWidth={2} strokeDasharray="4,3" /></svg><span style={{ color: "rgba(255,255,255,0.7)" }}>Forecast ({appliedForecastDays}d)</span></div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}><svg width={16} height={12}><rect x={0} y={0} width={16} height={12} fill={color} fillOpacity={0.15} rx={2} /></svg><span style={{ color: "rgba(255,255,255,0.7)" }}>Confidence Band</span></div>
      </div>
      {/* Right-edge resize handle */}
      <div onMouseDown={(e) => { e.stopPropagation(); fmRzRef.current = { startX: e.clientX, startY: e.clientY, startW: (fmContRef.current?.offsetWidth ?? fmSizeW) || 964, startH: (fmContRef.current?.offsetHeight ?? fmSizeH) || 600, mode: "w" }; }} style={{ position: "absolute", top: 40, bottom: 20, right: 0, width: 6, cursor: "ew-resize" }} />
      {/* Corner resize handle */}
      <div onMouseDown={(e) => { e.stopPropagation(); fmRzRef.current = { startX: e.clientX, startY: e.clientY, startW: (fmContRef.current?.offsetWidth ?? fmSizeW) || 964, startH: (fmContRef.current?.offsetHeight ?? fmSizeH) || 600, mode: "wh" }; }} style={{ position: "absolute", right: 0, bottom: 0, width: 16, height: 16, cursor: "nwse-resize", display: "flex", alignItems: "flex-end", justifyContent: "flex-end", padding: 2 }}>
        <svg width={10} height={10} viewBox="0 0 10 10"><path d="M9 1L1 9M5 1L1 5M9 5L5 9" stroke="rgba(255,255,255,0.3)" strokeWidth={1.5} strokeLinecap="round" /></svg>
      </div>
    </PopupWindow>
  );
}
