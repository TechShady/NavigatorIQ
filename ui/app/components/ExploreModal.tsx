import { PopupWindow, PopupCloseButton, PopupStatusWindow } from "./PopupWindow";
import { LoadingSpinner } from "./LoadingSpinner";
import React, { useEffect, useState, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { getEnvironmentUrl } from "@dynatrace-sdk/app-environment";
import { useDql } from "@dynatrace-sdk/react-hooks";
import type { HeatMetricConfig, FtrPillId, FtrPillSettings } from "../types";
import { buildConversionAnalysisQueries, buildConversionDrilldownQuery, buildDqlDetailQuery, buildDqlDrilldownQuery, buildEntityBreakdownQuery, buildErrorRateSessionCountQuery, buildFrontendBreakdownQuery, buildFrontendHistoryQuery, buildMetricDimensionQuery, dimensionMetricKey, dqlHistoryChunks, followTheRedDimensions, frontendDimensionExpression, getMobileErrorDrilldownFrontend, isMobileSessionDrilldown, isMobileTimeseriesMetricQuery, makeDqlMetricFmt, makeMetricFmt, parseDqlDrilldownRecords, parseErrorRateSessionCounts, parseFrontendDimensionRecords, parseMetricDimensionRecords, resolveDqlTimeframeEnd } from "../queries";
import { analysisWindow, AnalysisWindowControl } from "./AnalysisWindowControl";
import { DEFAULT_HEAT_METRICS, FRONTEND_CHART_DIMENSIONS, isBuiltInRowQuery, resolveFtrPills, FTR_PILL_SECTIONS } from "../constants";
import { executeDetailQuery, usesMobileSessionRows, withNoScanLimit } from "./DqlDrillData";
import type { DetailQuery } from "./DqlDrillData";
import { useDetailQuery } from "./SegmentQueryContext";
import { formatQueryError } from "./HistoryChunkRetry";
import { ForecastModal } from "./ForecastModal";
import { KpiHeatmapPanel } from "./KpiHeatmapPanel";
import { DimensionModal } from "./DimensionModal";
import type { DimSlice } from "./DimensionModal";
import { MobileSessionDrillPanel } from "./MobileSessionDrillPanel";
import type { MobileSessionDrill } from "./MobileSessionDrillPanel";
import { ImpactPanel } from "./ImpactPanel";
import { DqlSharedPanel } from "./DqlSharedPanel";
import { resolveExploreAppLink, resolveFtrLink } from "../ftrLinks";
import { DeepDivePanel } from "./DeepDivePanel";
import type { DeepDiveCandidate } from "./DeepDivePanel";
import { fetchDeepDiveSeries } from "./DeepDiveData";
import type { DeepDiveTarget } from "./DeepDiveData";
import { deepDiveScoreAt, parseDeepDiveChunk } from "../deepDiveAnalysis";
import { DynatraceIntelligenceSection, INTELLIGENCE_PRINT_STYLES } from "./DynatraceIntelligence";
import { SimulationPanel } from "./SimulationPanel";
import type { SimulationContext } from "./SimulationData";
import { FtrSkillPanel } from "./FtrSkillPanel";
import type { FtrSkillContext } from "../ftrSkill";

// ─── PDF export helpers ──────────────────────────────────────────────────────

function htmlEsc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function printPanel(title: string, bodyHtml: string) {
  const w = window.open("", "_blank");
  if (!w) return;
  w.document.write(`<!DOCTYPE html><html><head><title>${title}</title><style>body{font-family:Arial,sans-serif;padding:28px;color:#111;line-height:1.65}h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;margin:16px 0 6px;color:#444}p,li,td,th{font-size:13px}table{border-collapse:collapse;width:100%;margin:8px 0}th{text-align:left;padding:5px 10px;background:#f0f0f0;border:1px solid #ddd;font-size:12px}td{padding:5px 10px;border:1px solid #eee}.meta{font-size:11px;color:#888;margin-bottom:18px}.pos{color:#c0392b}.neg{color:#27ae60}@media print{body{padding:0}}</style></head><body>${bodyHtml}<script>window.onload=function(){window.print()}<\/script></body></html>`);
  w.document.close();
}

// ─── Entity config ───────────────────────────────────────────────────────────

interface EntityConfig {
  entityField: string;
  appLabel: string;
  queryType?: "timeseries" | "userevents" | "frontend";
  rumExpr?: string;
  rumScaleDivisor?: number;
  valueMultiplier?: number;
  valueUnit?: string;
  entityUrl: (envUrl: string, entityId: string) => string;
  appUrl: (envUrl: string) => string;
}

const SORT = "healthIndicators%3Adescending";

function detectEntityConfig(metricKey: string, metricLabel: string, dimensions?: string): EntityConfig | null {
  if (metricKey.startsWith("dt.service.")) {
    return {
      entityField: "dt.smartscape.service",
      appLabel: "Services",
      valueMultiplier: metricKey.includes("response_time") ? 1 / 1000000 : undefined,
      valueUnit: metricKey.includes("response_time") ? "ms" : metricKey === "dt.service.request.failure_rate" ? "%" : undefined,
      entityUrl: (e, id) => `${e}/ui/apps/dynatrace.services/explorer/services?perspective=performance&sort=${SORT}&detailsId=${id}&sidebarOpen=false`,
      appUrl: (e) => `${e}/ui/apps/dynatrace.services/explorer/services?perspective=performance&sort=${SORT}`,
    };
  }
  if (metricKey.startsWith("dt.rum.") || metricKey.startsWith("dt.frontend.")) {
    const lbl = metricLabel.toLowerCase();
    const isErrorRate = metricKey === "dt.rum.error.count" || (lbl.includes("error") && lbl.includes("rate"));
    const isCount = (metricKey === "dt.frontend.error.count" || metricKey === "dt.rum.error.count") && !isErrorRate;
    const isCls = metricKey.includes("cumulative_layout_shift");
    const goToErrors = isCount || isErrorRate;
    if (goToErrors || isCls || metricKey.startsWith("dt.rum.useraction.")) {
      const valueUnit = isCls || isCount ? undefined : isErrorRate ? "%" : "ms";
      return {
        entityField: "dt.smartscape.frontend",
        appLabel: "Digital Experience",
        queryType: "frontend",
        valueUnit,
        entityUrl: (e, id) => goToErrors
          ? `${e}/ui/apps/dynatrace.error.inspector/all?tf=now-2h%3Bnow`
          : `${e}/ui/apps/dynatrace.experience.vitals/performance/web/${id}`,
        appUrl: (e) => goToErrors ? `${e}/ui/apps/dynatrace.error.inspector/all?tf=now-2h%3Bnow` : `${e}/ui/apps/dynatrace.experience.vitals`,
      };
    }
    return {
      entityField: "dt.smartscape.frontend",
      appLabel: "Digital Experience",
      queryType: "frontend",
      valueUnit: "ms",
      entityUrl: (e, id) => `${e}/ui/apps/dynatrace.experience.vitals/performance/web/${id}`,
      appUrl: (e) => `${e}/ui/apps/dynatrace.experience.vitals`,
    };
  }
  if (metricKey.startsWith("dt.network.")) {
    return {
      entityField: "dt.entity.custom_device",
      appLabel: "Network",
      entityUrl: (e, id) => `${e}/ui/apps/dynatrace.infraops/explorer/Network/Network%20devices?perspective=Health&sort=${SORT}&fullPageId=${id}`,
      appUrl: (e) => `${e}/ui/apps/dynatrace.infraops/explorer/Network/Network%20devices?perspective=Health&sort=${SORT}`,
    };
  }
  if (metricKey.startsWith("dt.process.network.")) {
    return {
      entityField: "dt.smartscape.host",
      appLabel: "Infrastructure",
      entityUrl: (e, id) => `${e}/ui/apps/dynatrace.infraops/explorer/Compute/Hosts?perspective=Health&sort=${SORT}&fullPageId=${id}`,
      appUrl: (e) => `${e}/ui/apps/dynatrace.infraops/explorer/Network/Network%20devices?perspective=Health&sort=${SORT}`,
    };
  }
  if (metricKey.startsWith("dt.host.") || metricKey.startsWith("dt.process.")) {
    return {
      entityField: "dt.smartscape.host",
      appLabel: "Infrastructure",
      valueUnit: metricKey.includes("cpu") || metricKey.includes("mem") ? "%" : undefined,
      entityUrl: (e, id) => `${e}/ui/apps/dynatrace.infraops/explorer/Compute/Hosts?perspective=Health&sort=${SORT}&fullPageId=${id}`,
      appUrl: (e) => `${e}/ui/apps/dynatrace.infraops/explorer/Compute/Hosts?perspective=Health&sort=${SORT}`,
    };
  }
  if (metricKey.startsWith("dt.database_service.") || metricKey.startsWith("dt.db.")) {
    return {
      entityField: "dt.smartscape.service",
      appLabel: "Services",
      valueMultiplier: 1 / 1000000, valueUnit: "ms",
      entityUrl: (e, id) => `${e}/ui/apps/dynatrace.services/explorer/services?perspective=performance&sort=${SORT}&detailsId=${id}&sidebarOpen=false`,
      appUrl: (e) => `${e}/ui/apps/dynatrace.services/explorer/services?perspective=performance&sort=${SORT}`,
    };
  }
  if (metricKey.startsWith("dt.kubernetes.") || metricKey.startsWith("dt.k8s.")) {
    return {
      entityField: "dt.smartscape.k8s_namespace",
      appLabel: "Kubernetes",
      entityUrl: (e, id) => `${e}/ui/entity/${id}`,
      appUrl: (e) => `${e}/ui/apps/dynatrace.kubernetes`,
    };
  }
  return dimensions?.trim() ? {
    entityField: "",
    appLabel: "Dynatrace",
    entityUrl: e => `${e}/ui`,
    appUrl: e => `${e}/ui`,
  } : null;
}

// ─── Query helpers ────────────────────────────────────────────────────────────

// Double the window for previous-period comparison, e.g. "now()-2h" → "now()-4h".
// Returns the original string unchanged if it doesn't match the expected pattern.
function doubleFrom(from: string): string {
  const m = from.match(/^now\(\)-(\d+)(ms|s|m|h|d|w)$/i);
  if (!m) return from;
  return `now()-${parseInt(m[1], 10) * 2}${m[2]}`;
}

function previousRange(from: string, to: string): { from: string; to: string } | undefined {
  const previousFrom = doubleFrom(from);
  if (previousFrom !== from) return { from: previousFrom, to: from };
  const startMs = Date.parse(from.replace(/^"|"$/g, ""));
  const endMs = Date.parse(to.replace(/^"|"$/g, ""));
  const durationMs = endMs - startMs;
  if (!Number.isFinite(durationMs) || durationMs <= 0) return undefined;
  return {
    from: JSON.stringify(new Date(startMs - durationMs).toISOString()),
    to: JSON.stringify(new Date(startMs).toISOString()),
  };
}

// ─── Query builder ────────────────────────────────────────────────────────────

function metricScale(metric: HeatMetricConfig | undefined, cfg: EntityConfig): number {
  if (metric?.displayUnit) return metric.displayUnit === "ns->ms" ? 1e-6 : metric.displayUnit === "µs->ms" ? 1e-3 : metric.displayUnit === "cls" ? 0.0001 : 1;
  return cfg.valueMultiplier ?? 1;
}

function buildExploreQuery(metricKey: string, metricLabel: string, cfg: EntityConfig, from: string, to: string, dimension: string, metric?: HeatMetricConfig): string {
  if (cfg.queryType === "frontend") {
    return buildFrontendBreakdownQuery(metricKey, metricLabel, dimension, from, to, metric?.appScope);
  }

  if (cfg.queryType === "userevents") {
    const lines = [
      `fetch user.events, from:${from}, to:${to}`,
      `| filterOut dt.rum.user_type == "synthetic"`,
      `| filter characteristics.has_page_summary or characteristics.has_w3c_navigation_timings`,
      `| summarize avgValue=${cfg.rumExpr ?? "percentile(duration, 75)"},`,
      `    by:{entityId=coalesce(toString(dt.entity.browser_application), ""),`,
      `        displayName=coalesce(app.name, toString(dt.entity.browser_application), "All Applications")}`,
    ];
    if (cfg.rumScaleDivisor) lines.push(`| fieldsAdd avgValue = avgValue / ${cfg.rumScaleDivisor}`);
    lines.push(`| filter isNotNull(avgValue) and avgValue > 0`, `| sort avgValue desc`, `| limit 10`);
    return lines.join("\n");
  }

  return buildEntityBreakdownQuery(metricKey, cfg.entityField, from, to, metricScale(metric, cfg), dimension, metric);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatVal(v: unknown, unit?: string): string {
  const n = Number(v);
  if (!isFinite(n)) return "—";
  if (unit === "ms") return `${n >= 1000 ? (n / 1000).toFixed(1) + "s" : n.toFixed(0) + "ms"}`;
  if (unit === "%") return `${n.toFixed(1)}%`;
  const suf = unit ? ` ${unit}` : "";
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M${suf}`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K${suf}`;
  if (n > 0 && n < 1) return `${n.toFixed(3)}${suf}`;
  return `${n.toFixed(1)}${suf}`;
}

function formatCount(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(Math.round(n));
}

// Build Dynatrace timeframe query params from DQL from/to strings.
// Produces: tf=<dtformat>%3B<dtformat>&from=<dql-encoded>&to=<dql-encoded>
// - tf uses Dynatrace's own format (now-2h, epoch ms)
// - from/to use URL-encoded DQL expressions (now%28%29-2h, ISO strings)
function buildTfParam(from: string, to: string): string {
  function stripQ(s: string): string { return s.replace(/^"|"$/g, ""); }
  function toDtTf(s: string): string {
    const c = stripQ(s);
    if (c === "now()") return "now";
    const rel = c.match(/^now\(\)-(\d+)(ms|s|m|h|d|w)$/i);
    if (rel) return `now-${rel[1]}${rel[2]}`;
    const ms = new Date(c).getTime();
    if (!isNaN(ms)) return String(ms);
    return c;
  }
  const tf = `tf=${encodeURIComponent(toDtTf(from) + ";" + toDtTf(to))}`;
  const fp = `from=${encodeURIComponent(stripQ(from))}`;
  const tp = `to=${encodeURIComponent(stripQ(to))}`;
  return `${tf}&${fp}&${tp}`;
}

// Strips any existing tf/from/to params then appends the new set.
function appendTfToUrl(url: string, tfParam: string): string {
  const [withoutHash, hash] = url.split("#");
  const [path, qs] = withoutHash.split("?");
  const kept = qs ? qs.split("&").filter(p => !/^(tf|from|to)=/.test(p)) : [];
  const result = path + "?" + [...kept, tfParam].join("&");
  return hash ? `${result}#${hash}` : result;
}

function openEntity(envUrl: string, entityId: string, cfg: EntityConfig, displayName?: string, appEntityId?: string, pageName?: string, tfParam?: string) {
  const isErrors = cfg.appUrl(envUrl).includes("error.inspector");
  let url: string;
  if (isErrors) {
    url = cfg.appUrl(envUrl);
    if (cfg.queryType === "frontend" && displayName) {
      url = `${url}#filtering=Frontend+%3D+%22${displayName.replace(/[_ ]/g, "+")}%22+`;
    }
  } else if (entityId) {
    const baseUrl = cfg.entityUrl(envUrl, entityId);
    if (pageName && cfg.queryType === "frontend") {
      const encoded = encodeURIComponent(btoa(pageName));
      url = `${baseUrl}/pages/${encoded}?setQuickFilter=%7B%22frontendType%22%3A%7B%22selected%22%3A%5B%22web%22%5D%7D%7D`;
    } else {
      url = baseUrl;
    }
  } else {
    url = cfg.appUrl(envUrl);
  }
  if (tfParam) url = appendTfToUrl(url, tfParam);
  try { window.open(url, "_blank"); }
  catch { window.open(url.replace(envUrl, ""), "_blank"); }
}

// ─── Higher-is-better helper ─────────────────────────────────────────────────

function isHigherBetter(metricKey: string, metricLabel: string): boolean {
  const lbl = metricLabel.toLowerCase();
  if (/conversion/i.test(lbl) || /apdex/i.test(lbl)) return true;
  return false;
}

// ─── Entity sparkline query ───────────────────────────────────────────────────

function buildEntitySparklineQuery(
  metricKey: string,
  cfg: EntityConfig,
  row: EntityRow,
  analyzeDays: number,
  datapointMinutes: number,
  metric?: HeatMetricConfig,
  range?: { from: string; to: string },
): { query: string; valueField: string; scale: number; isArray: boolean } {
  const fromStr = range?.from ?? `now()-${analyzeDays}d`;
  const intervalStr = `${datapointMinutes}m`;

  // For timeseries metrics (services, hosts, k8s, etc.) — timeseries command returns val as an array
  const isServiceRate = metricKey === "dt.service.request.failure_rate";
  const denominator = metric?.type === "ratio" ? metric.denominatorKey : undefined;
  if (metric?.type === "ratio" && !denominator) throw new Error("A denominator metric is required for a ratio breakdown.");
  const scale = isServiceRate || denominator ? 1 : metricScale(metric, cfg);
  const aggregation = isServiceRate
    ? "failures=sum(dt.service.request.failure_count, default:0), requests=sum(dt.service.request.count)"
    : denominator && metric
      ? `failures=${metric.aggregation}(${dimensionMetricKey(metric.metricKey)}), requests=${metric.aggregation}(${dimensionMetricKey(denominator)})`
      : `val=${metric?.aggregation ?? (["dt.service.request.count", "dt.service.request.failure_count"].includes(metricKey) ? "sum" : "avg")}(${dimensionMetricKey(metricKey)})`;
  return {
    query: [
      `timeseries ${aggregation}, from:${fromStr}, to:${range?.to ?? "now()"}, interval:${intervalStr}, by:{${row.dimensionField}}`,
      `| filter toString(${row.dimensionField}) == ${JSON.stringify(row.dimensionValue)}`,
      ...(isServiceRate || denominator ? ["| fieldsAdd val=if(requests[] > 0, failures[] * 100.0 / requests[])"] : []),
      `| fields val, timeframe, interval`,
    ].join("\n"),
    valueField: "val",
    scale,
    isArray: true,
  };
}

async function fetchEntitySparkline(query: string, valueField: string, scale: number, isArray: boolean, execute: DetailQuery): Promise<number[]> {
  const records = await execute(query);
  if (records.length === 0) return [];
  if (isArray) {
    // timeseries command: single row, val is an array of bucket values
    const raw = records[0][valueField];
    if (Array.isArray(raw)) return (raw as unknown[]).map(v => v == null ? Number.NaN : Number(v) * scale);
    return [];
  }
  // summarize+bin: one row per bucket, each with a scalar value
  return records.map((r) => r[valueField] == null ? Number.NaN : Number(r[valueField]) * scale);
}

async function fetchRowSparkline(metricKey: string, metricLabel: string, cfg: EntityConfig, row: EntityRow, days: number, minutes: number, metric: HeatMetricConfig | undefined, execute: DetailQuery, selectedEnd?: string): Promise<number[]> {
  if (cfg.queryType !== "frontend" && !selectedEnd) {
    const { query, valueField, scale, isArray } = buildEntitySparklineQuery(metricKey, cfg, row, days, minutes, metric);
    return fetchEntitySparkline(query, valueField, scale, isArray, execute);
  }
  const bucketMs = minutes * 60000;
  const endMs = Math.floor((selectedEnd ? resolveDqlTimeframeEnd(selectedEnd) : Date.now()) / bucketMs) * bucketMs;
  const count = Math.floor(days * 86400000 / bucketMs);
  const chunks = dqlHistoryChunks(endMs - count * bucketMs, endMs, bucketMs);
  const results = await Promise.all(chunks.map(async chunk => {
    const from = JSON.stringify(new Date(chunk.startMs).toISOString());
    const to = JSON.stringify(new Date(chunk.endMs).toISOString());
    if (cfg.queryType === "frontend") {
      const query = buildFrontendHistoryQuery(metricKey, metricLabel, row.dimensionField, row.dimensionValue, from, to, `${minutes}m`, metric?.appScope);
      return parseDeepDiveChunk(await execute(query, true), chunk.startMs, chunk.endMs, bucketMs);
    }
    const built = buildEntitySparklineQuery(metricKey, cfg, row, days, minutes, metric, { from, to });
    const records = (await execute(built.query, true)).map(record => ({
      ...record,
      value: Array.isArray(record.val) ? record.val.map(value => typeof value === "number" ? value * built.scale : value) : record.val,
    }));
    return parseDeepDiveChunk(records, chunk.startMs, chunk.endMs, bucketMs);
  }));
  return results.flat().map(value => value ?? Number.NaN);
}

// ─── Entity Diagnose Overlay ──────────────────────────────────────────────────
// Adapted from UserJourney KpiPanelOverlay (panel === "diagnose") — logic identical,
// entity context passed via label.

function exportDiagnosePdf(label: string, scenarios: Array<{id: string; icon: string; title: string; status: string; finding: string; rec: string}>, intelligence: Element | null) {
  const w = window.open("", "_blank");
  if (!w) {
    window.alert("Unable to open the PDF report. Please allow pop-ups and try again.");
    return;
  }
  const sc: Record<string, string> = { ok: "#0D9C29", warning: "#FFC800", critical: "#E00000", info: "#4589FF" };
  const rows = scenarios.map(s => `<div style="margin:6px 0;padding:8px 12px;background:#1a1e36;border-radius:6px;border-left:3px solid ${sc[s.status]}"><strong style="color:#fff">${s.icon} ${s.title}</strong> <span style="font-size:10px;color:${sc[s.status]};float:right;font-weight:bold">${s.status.toUpperCase()}</span><br><span style="color:#9ca3af;font-size:11px">${s.finding}</span><br><span style="color:#6b7280;font-size:11px">→ ${s.rec}</span></div>`).join("");
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Diagnose — ${label}</title><style>body{font-family:'Segoe UI',system-ui,sans-serif;background:#0f1221;color:#e8eaf0;padding:32px;font-size:13px}h1{margin-bottom:4px}strong{color:#e8eaf0}@media print{body{background:#fff;color:#111}strong{color:#111}}</style></head><body><h1>🩺 Diagnose — ${label}</h1><p style="color:#6b7280;font-size:12px;margin-bottom:20px">Generated ${new Date().toLocaleString()}</p>${rows}</body></html>`;
  w.document.write(html);
  w.document.close();
  const style = w.document.createElement("style");
  style.textContent = INTELLIGENCE_PRINT_STYLES;
  w.document.head.appendChild(style);
  if (intelligence) w.document.body.appendChild(w.document.importNode(intelligence, true));
  setTimeout(() => w.print(), 400);
}

interface EntityDiagnoseOverlayProps {
  label: string;
  personaLabel: string;
  metricLabel: string;
  entityId?: string;
  entityField?: string;
  entityName: string;
  from: string;
  to: string;
  rawValue: number;
  sparkline: number[];
  color?: string;
  effectiveHigherIsBetter: boolean;
  onClose: () => void;
  historyControl?: React.ReactNode;
  selectedRangeSegments?: React.ReactNode;
}

function EntityDiagnoseOverlay({ label, personaLabel, metricLabel, entityId, entityField, entityName, from, to, rawValue, sparkline, color = "#4589FF", effectiveHigherIsBetter, onClose, historyControl, selectedRangeSegments }: EntityDiagnoseOverlayProps) {
  const valid = sparkline.filter((v) => isFinite(v) && v != null);
  const mean = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : 0;
  const std = valid.length > 1 ? Math.sqrt(valid.reduce((a, v) => a + (v - mean) ** 2, 0) / valid.length) : 0;
  const curr = rawValue;
  const pMax = valid.length ? Math.max(...valid) : 0;
  const lastFew = valid.slice(-4);
  const recentTrend = lastFew.length >= 2 ? (lastFew[lastFew.length - 1] - lastFew[0]) / (lastFew[0] || 1) * 100 : 0;
  const fmt = (v: number) => v >= 1000000 ? `${(v / 1000000).toFixed(1)}M` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v >= 10 ? v.toFixed(0) : v.toFixed(2);

  const n = valid.length;
  const isWorsening = effectiveHigherIsBetter ? recentTrend < -5 : recentTrend > 5;
  const worsePct = Math.abs(recentTrend);
  const funnelImpact = isWorsening ? Math.min(20, worsePct * 0.4) : 0;
  const peakIdx = valid.length ? valid.indexOf(Math.max(...valid)) : 0;
  const peakToMean = mean > 0 ? pMax / mean : 1;
  const peakIsMid = n > 4 && peakIdx > n * 0.2 && peakIdx < n * 0.8;
  const trafficScaling = peakIsMid && peakToMean > 1.3;
  const isBusinessOutcome = /revenue|conversion.?rate|^cr$|cvr|conv\.?\s*rate/i.test(label);

  let changePointIdx = -1;
  let maxShift = 0;
  for (let ci = 2; ci < n - 2; ci++) {
    const before = valid.slice(0, ci).reduce((a, b) => a + b, 0) / ci;
    const after = valid.slice(ci).reduce((a, b) => a + b, 0) / (n - ci);
    const shift = Math.abs(after - before);
    if (shift > maxShift) { maxShift = shift; changePointIdx = ci; }
  }
  const changeDetected = maxShift > mean * 0.12 && changePointIdx > 0;
  const changePct = mean > 0 ? (maxShift / mean) * 100 : 0;
  const changePos = changeDetected ? Math.round((changePointIdx / n) * 100) : 0;

  const p50e = mean, p75e = mean + 0.674 * std, p90e = mean + 1.282 * std, p95e = mean + 1.645 * std, p99e = mean + 2.326 * std;
  const longTail = std > 0 && p50e > 0 && p99e > p50e * 2.5;

  const velDiffs = valid.slice(1).map((v, i) => v - valid[i]);
  const velPos = velDiffs.filter(d => d > std * 0.05).length;
  const velNeg = velDiffs.filter(d => d < -std * 0.05).length;
  const monotone = velDiffs.length > 0 ? Math.max(velPos, velNeg) / velDiffs.length : 0;
  const lag4 = Math.max(2, Math.floor(n / 4));
  let acorr4Num = 0;
  const lag4Count = n > lag4 * 2 ? n - lag4 : 0;
  for (let li = 0; li < lag4Count; li++) acorr4Num += (valid[li] - mean) * (valid[li + lag4] - mean);
  const lag4Den = std * std * lag4Count;
  const acorr4 = lag4Den > 0 ? acorr4Num / lag4Den : 0;
  const zScores = valid.map(v => std > 0 ? Math.abs((v - mean) / std) : 0);
  const spikeCount = zScores.filter(z => z > 2.5).length;
  const hasSpikePattern = spikeCount >= 1 && spikeCount <= Math.max(2, Math.floor(n * 0.1));
  const trendType =
    hasSpikePattern && spikeCount <= 2 ? "One-time spike"
    : acorr4 > 0.5 ? "Cyclical / periodic"
    : monotone > 0.65 && velPos > velNeg ? (effectiveHigherIsBetter ? "Steadily improving" : "Gradually worsening")
    : monotone > 0.65 && velNeg > velPos ? (effectiveHigherIsBetter ? "Gradually declining" : "Steadily improving")
    : Math.abs(recentTrend) < 3 ? "Stable"
    : "Variable / mixed";
  const trendBad = trendType === "Gradually worsening" || trendType === "Gradually declining";
  const detThreshold = effectiveHigherIsBetter ? mean - std : mean + std;
  const nearThreshold = effectiveHigherIsBetter ? curr < detThreshold * 1.1 : curr > detThreshold * 0.9;

  const diagSc: Record<string, string> = { ok: "#0D9C29", warning: "#FFC800", critical: "#E00000", info: "#4589FF" };
  const diagSl: Record<string, string> = { ok: "OK", warning: "REVIEW", critical: "CRITICAL", info: "INFO" };

  const diagnoseScenarios = [
    { id: "traffic", icon: "🚦", title: "Traffic Scaling",
      status: trafficScaling ? "warning" : "ok",
      finding: trafficScaling ? `Peak value (${fmt(pMax)}) occurs mid-period — consistent with traffic surge impact. Peak-to-mean: ${peakToMean.toFixed(1)}x.` : `No clear mid-period peak surge. Peak-to-mean: ${peakToMean.toFixed(1)}x — scaling likely not the primary cause.`,
      rec: trafficScaling ? `Monitor when ${label} exceeds ~${fmt(mean * 1.15)}. Consider auto-scaling or caching during peak load.` : "Investigate other causes. Traffic volume scaling appears stable." },
    { id: "funnel", icon: "📉", title: isBusinessOutcome ? "Performance Drivers (Funnel Impact)" : "Funnel Exits & Conversion",
      status: isBusinessOutcome ? "info" : isWorsening ? (worsePct > 10 ? "critical" : "warning") : "ok",
      finding: isBusinessOutcome ? `${label} IS the conversion/revenue metric. Focus on what drives it: LCP, Error Rate, TTFB, INP, and Apdex have the strongest correlation.` : isWorsening ? `Recent ${worsePct.toFixed(1)}% ${effectiveHigherIsBetter ? "decline" : "increase"} may drive early funnel exits. Est. ~${funnelImpact.toFixed(1)}% conversion impact.` : `${label} is relatively stable. Low funnel exit risk at current values.`,
      rec: isBusinessOutcome ? "Use the KPI cards for LCP, Error Rate, TTFB, and INP — those metrics have the highest leverage on your conversion/revenue outcomes." : isWorsening ? `A ${worsePct.toFixed(0)}% worsening adds ~${funnelImpact.toFixed(1)}% abandonment. Check Business Analytics revenue data.` : "Continue monitoring. Set an alert if the trend reverses." },
    { id: "browser-geo", icon: "🌍", title: "Browser / Geo Specificity",
      status: (std > mean * 0.25 ? "warning" : "info") as "warning" | "info",
      finding: std > mean * 0.25
        ? `High variance detected (σ/μ = ${(std / Math.max(mean, 0.001) * 100).toFixed(0)}%) — a specific browser or region may be an outlier. Mean: ${fmt(mean)}, σ: ${fmt(std)}.`
        : `Consistent performance (σ/μ = ${(std / Math.max(mean, 0.001) * 100).toFixed(0)}%). No strong signal that a single browser or geo is driving the metric.`,
      rec: std > mean * 0.25
        ? `Open the Dimension chip to check if any browser or country has values ≥2× the avg of ${fmt(mean)}. Prioritize segments with both high traffic share and high metric values.`
        : `Open the Dimension chip to confirm uniform distribution. No immediate action required unless a low-traffic segment shows extreme values.` },
    { id: "pages", icon: "📋", title: "Pages / Actions Focus",
      status: (peakToMean > 2 ? "warning" : "info") as "warning" | "info",
      finding: peakToMean > 2
        ? `Peak ${fmt(pMax)} is ${peakToMean.toFixed(1)}× the mean ${fmt(mean)} — specific pages likely drive the overall metric up. Aggregate P75 may mask page-level hot spots.`
        : `Peak-to-mean ratio is ${peakToMean.toFixed(1)}× — performance is relatively uniform. Individual pages are unlikely to be dramatically worse than the aggregate.`,
      rec: peakToMean > 2
        ? `Use the Dimension chip or Dynatrace Digital Experience to split by page. Focus on pages with both high session share and values ≥${fmt(mean * 1.5)}.`
        : `Page-level breakdown is optional here. If you do split, prioritize pages with the highest traffic volume for optimization ROI.` },
    { id: "change", icon: "🔄", title: "Change / Deployment",
      status: changeDetected ? (changePct > 20 ? "critical" : "warning") : "ok",
      finding: changeDetected ? `Significant change point at ~${changePos}% into the period. Values shifted by ~${changePct.toFixed(0)}% (${fmt(maxShift)}).` : "No significant change point detected. Values appear to transition smoothly.",
      rec: changeDetected ? `Correlate with Dynatrace release events near the ${changePos}% mark. Check Change Intelligence or Dynatrace Intelligence for automated RCA.` : "No deployment correlation needed. Monitor for new releases." },
    { id: "distribution", icon: "📊", title: "Performance Distribution (P50–P99)",
      status: longTail ? "warning" : "ok",
      finding: `P50: ${fmt(Math.max(0, p50e))}, P75: ${fmt(Math.max(0, p75e))}, P90: ${fmt(Math.max(0, p90e))}, P95: ${fmt(Math.max(0, p95e))}, P99: ${fmt(Math.max(0, p99e))}`,
      rec: longTail ? `High P99/P50 ratio (${(p99e / Math.max(p50e, 0.001)).toFixed(1)}x) indicates a long tail — investigate outlier sessions.` : `Distribution looks reasonable (P99/P50: ${(p99e / Math.max(p50e, 0.001)).toFixed(1)}x). Most users have a consistent experience.` },
    { id: "trend", icon: "📈", title: "Trend Pattern",
      status: trendBad ? "warning" : acorr4 > 0.5 ? "info" : "ok",
      finding: `Pattern: ${trendType}.${acorr4 > 0.3 ? ` Autocorrelation: ${(acorr4 * 100).toFixed(0)}%.` : ""}${hasSpikePattern ? ` Spike occurrences: ${spikeCount}.` : ""}`,
      rec: trendType === "One-time spike" ? "Isolated event. Verify against deployments or external events. Likely not systemic — watch for recurrence." : trendType === "Cyclical / periodic" ? "Cyclical behavior detected. Set time-based alerts aligned to the cycle." : trendBad ? "Gradual degradation in progress. Investigate root cause before it impacts more users — check for memory or resource leaks." : "Pattern is healthy or stable. Continue monitoring with existing alerts." },
    { id: "threshold", icon: "⚡", title: "Deterioration Threshold",
      status: nearThreshold ? "warning" : "ok",
      finding: `Estimated threshold: ${fmt(Math.max(0, detThreshold))} (mean ${effectiveHigherIsBetter ? "−" : "+"}1σ).${nearThreshold ? ` Current value (${fmt(curr)}) is near or past the threshold.` : ""}`,
      rec: `Set a Dynatrace alert when ${label} ${effectiveHigherIsBetter ? "falls below" : "exceeds"} ${fmt(Math.max(0, detThreshold))} to catch deterioration early.` },
  ];

  const panelSeverity = diagnoseScenarios.some(s => s.status === "critical") ? "critical" : diagnoseScenarios.some(s => s.status === "warning") ? "warning" : "ok";
  const severityColor: Record<string, string> = { ok: "#0D9C29", warning: "#FFC800", critical: "#E00000" };
  const severityLabel: Record<string, string> = { ok: "OK", warning: "REVIEW", critical: "CRITICAL" };
  const crit = diagnoseScenarios.filter(s => s.status === "critical").map(s => s.title);
  const warn = diagnoseScenarios.filter(s => s.status === "warning").map(s => s.title);
  const all = [...crit, ...warn];
  const execSummary = all.length === 0
    ? `All ${diagnoseScenarios.length} diagnostic scenarios appear healthy for ${label}.`
    : `${all.length} scenario(s) need attention: ${all.join(", ")}.`;
  const nextStep = diagnoseScenarios.find(s => s.status === "critical")?.rec
    ?? diagnoseScenarios.find(s => s.status === "warning")?.rec
    ?? "No critical issues detected. Review REVIEW-status scenarios for optimization opportunities.";
  const intelligenceContext = [
    `Persona: ${personaLabel}`,
    `Selected entity: ${entityName}${entityField ? ` (${entityField})` : ""}${entityId ? `, verified entity ID ${entityId}` : ""}`,
    `Metric: ${metricLabel}; current value ${fmt(rawValue)}; direction ${effectiveHigherIsBetter ? "higher is better" : "lower is better"}.`,
    `Timeframe: ${from.replace(/^"|"$/g, "")} to ${to.replace(/^"|"$/g, "")}.`,
    `Observed series summary: ${n} data points, mean ${fmt(mean)}, standard deviation ${fmt(std)}, peak ${fmt(pMax)}, peak-to-mean ${peakToMean.toFixed(2)}x, recent change ${recentTrend.toFixed(1)}%.`,
    `Local diagnostic summary: ${execSummary}`,
    ...diagnoseScenarios.map(s => `${s.title} (${s.status}): ${s.finding} Suggested action: ${s.rec}`),
  ].join("\n");
  const intelligencePrompt = `Analyze this Follow the Red Diagnose investigation for the ${personaLabel} persona and the selected entity ${entityName}. Explain why ${metricLabel} is at the observed value, identify a likely root cause only when the evidence supports it, and give a prioritized triage plan. Return concise Markdown with sections: Short answer, Evidence, Likely root cause, and How to triage. Clearly separate observed facts from hypotheses, call out missing evidence, and do not invent traces, deployments, problems, or causes.`;

  const [dPos, setDPos] = useState(() => ({ x: Math.max(20, window.innerWidth / 2 - 300), y: Math.max(20, window.innerHeight / 2 - 260) }));
  const [dSizeW, setDSizeW] = useState(0);
  const [dSizeH, setDSizeH] = useState(0);
  const dDragRef = useRef<{ startX: number; startY: number; startL: number; startT: number } | null>(null);
  const dRzRef = useRef<{ startX: number; startY: number; startW: number; startH: number; mode: "w" | "h" | "wh" } | null>(null);
  const dContRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (dDragRef.current) { const { startX, startY, startL, startT } = dDragRef.current; setDPos({ x: startL + (e.clientX - startX), y: startT + (e.clientY - startY) }); }
      if (dRzRef.current) { const { mode, startX, startY, startW, startH } = dRzRef.current; if (mode === "w" || mode === "wh") setDSizeW(Math.max(380, startW + (e.clientX - startX))); if (mode === "h" || mode === "wh") setDSizeH(Math.max(300, startH + (e.clientY - startY))); }
    };
    const onUp = () => { dDragRef.current = null; dRzRef.current = null; };
    window.addEventListener("mousemove", onMove); window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  return createPortal(
    <PopupWindow ref={dContRef} style={{ position: "fixed", left: dPos.x, top: dPos.y, zIndex: 100010, background: "rgba(20,24,46,0.98)", border: `1px solid ${color}40`, borderRadius: 12, padding: "24px 28px", width: dSizeW > 0 ? dSizeW : 600, ...(dSizeH > 0 ? { height: dSizeH } : {}), boxShadow: "0 8px 40px rgba(0,0,0,0.5)", userSelect: "none", display: "flex", flexDirection: "column" }}>
      <div onMouseDown={(e) => { if ((e.target as HTMLElement).closest("button")) return; dDragRef.current = { startX: e.clientX, startY: e.clientY, startL: dPos.x, startT: dPos.y }; }} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12, cursor: "move" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: "#fff" }}>🩺 Diagnose</div>{historyControl}
            <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 10, background: `${severityColor[panelSeverity]}20`, color: severityColor[panelSeverity], letterSpacing: "0.5px", textTransform: "uppercase" as const }}>{severityLabel[panelSeverity]}</span>
          </div>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.5)" }}>{label}</div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button onClick={() => exportDiagnosePdf(label, diagnoseScenarios, dContRef.current?.querySelector('[aria-label="Dynatrace Intelligence analysis"]') ?? null)} style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 6, color: "#4589FF", padding: "4px 10px", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>📄 PDF</button>
          <PopupCloseButton onClick={onClose} style={{ background: "rgba(128,128,128,0.2)", border: "1px solid rgba(128,128,128,0.3)", borderRadius: 6, color: "#fff", padding: "4px 10px", cursor: "pointer", fontSize: 13 }}>✕</PopupCloseButton>
        </div>
      </div>
      <div style={{ padding: "8px 12px", marginBottom: 14, background: `${severityColor[panelSeverity]}12`, borderLeft: `3px solid ${severityColor[panelSeverity]}`, borderRadius: 6, fontSize: 12, fontWeight: 600, color: "rgba(255,255,255,0.85)", lineHeight: 1.5 }}>
        {execSummary}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, overflowY: "auto", paddingRight: 4, ...(dSizeH > 0 ? { flex: 1 } : { maxHeight: "50vh" }) }}>
        {selectedRangeSegments}
        <DynatraceIntelligenceSection prompt={intelligencePrompt} contextData={intelligenceContext} />
        {diagnoseScenarios.map(s => (
          <div key={s.id} style={{ padding: "10px 12px", background: "rgba(255,255,255,0.04)", borderRadius: 8, borderLeft: `3px solid ${diagSc[s.status]}` }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
              <span style={{ fontSize: 14 }}>{s.icon}</span>
              <span style={{ fontSize: 12, fontWeight: 700, color: "#fff" }}>{s.title}</span>
              <span style={{ marginLeft: "auto", fontSize: 10, fontWeight: 700, color: diagSc[s.status], textTransform: "uppercase" as const, letterSpacing: "0.5px" }}>{diagSl[s.status]}</span>
            </div>
            <div style={{ fontSize: 11, color: "rgba(255,255,255,0.6)", lineHeight: 1.5, marginBottom: 4 }}>{s.finding}</div>
            <div style={{ fontSize: 11, color: "rgba(255,255,255,0.42)", lineHeight: 1.5 }}>{"→"} {s.rec}</div>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 12, padding: "10px 14px", background: `${color}10`, borderLeft: `3px solid ${color}`, borderRadius: 6 }}>
        <div style={{ fontSize: 10, fontWeight: 700, color, textTransform: "uppercase" as const, letterSpacing: "0.5px", marginBottom: 4 }}>Recommended Next Step</div>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", lineHeight: 1.5 }}>{nextStep}</div>
      </div>
      {/* Right-edge resize handle */}
      <div onMouseDown={(e) => { e.stopPropagation(); dRzRef.current = { startX: e.clientX, startY: e.clientY, startW: (dContRef.current?.offsetWidth ?? dSizeW) || 600, startH: (dContRef.current?.offsetHeight ?? dSizeH) || 400, mode: "w" }; }} style={{ position: "absolute", top: 40, bottom: 20, right: 0, width: 6, cursor: "ew-resize" }} />
      {/* Corner resize handle */}
      <div onMouseDown={(e) => { e.stopPropagation(); dRzRef.current = { startX: e.clientX, startY: e.clientY, startW: (dContRef.current?.offsetWidth ?? dSizeW) || 600, startH: (dContRef.current?.offsetHeight ?? dSizeH) || 400, mode: "wh" }; }} style={{ position: "absolute", right: 0, bottom: 0, width: 16, height: 16, cursor: "nwse-resize", display: "flex", alignItems: "flex-end", justifyContent: "flex-end", padding: 2 }}>
        <svg width={10} height={10} viewBox="0 0 10 10"><path d="M9 1L1 9M5 1L1 5M9 5L5 9" stroke="rgba(255,255,255,0.3)" strokeWidth={1.5} strokeLinecap="round" /></svg>
      </div>
    </PopupWindow>,
    document.body
  );
}

function EntityDiagnoseSegments({ fetchGeo, fetchBrowser, first, second }: {
  fetchGeo: (pct: string, days: number) => Promise<DimSlice[]>;
  fetchBrowser: (pct: string, days: number) => Promise<DimSlice[]>;
  first: string; second: string;
}) {
  const [result, setResult] = useState<[DimSlice[], DimSlice[]] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    Promise.all([fetchGeo("P50", 30), fetchBrowser("P50", 30)])
      .then(data => { if (active) setResult(data); })
      .catch(reason => { if (active) setError(formatQueryError(reason)); });
    return () => { active = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const leading = (slices: DimSlice[]) => {
    const top = [...slices].sort((a, b) => b.value - a.value)[0];
    return top ? `${top.name}: ${top.value.toLocaleString()}` : "No data";
  };
  return <div style={{ padding: "10px 12px", background: "rgba(255,255,255,0.04)", borderRadius: 8 }}>
    <strong>Selected-range dimensions</strong>
    {error ? <div role="alert">{error}</div> : !result ? <LoadingSpinner message="Loading dimension data…" size="sm" padding={8} /> : <div>{first}: {leading(result[0])}<br />{second}: {leading(result[1])}</div>}
  </div>;
}

// ─── Entity Cost / Baseline Overlay ──────────────────────────────────────────

interface EntityCostBaselineProps {
  label: string;
  rawValue: number;
  sparkline: number[];
  color?: string;
  effectiveHigherIsBetter: boolean;
  panel: "cost" | "baseline";
  onClose: () => void;
  onOpenPanel?: (p: "cost" | "baseline") => void;
  historyControl?: React.ReactNode;
}

function EntityCostBaselineOverlay({ label, rawValue, sparkline, color = "#4589FF", effectiveHigherIsBetter, panel, onClose, onOpenPanel, historyControl }: EntityCostBaselineProps) {
  const valid = sparkline.filter((v) => isFinite(v) && v != null);
  const mean = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : 0;
  const std = valid.length > 1 ? Math.sqrt(valid.reduce((a, v) => a + (v - mean) ** 2, 0) / valid.length) : 0;
  const curr = rawValue;
  const pMax = valid.length ? Math.max(...valid) : 0;
  const pMin = valid.length ? Math.min(...valid) : 0;
  const fmt = (v: number) => v >= 1000000 ? `${(v / 1000000).toFixed(1)}M` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : v >= 10 ? v.toFixed(0) : v.toFixed(2);

  // Baseline: split period in half
  const n = valid.length;
  const mid = Math.floor(n / 2);
  const baselineMean = mid > 0 ? valid.slice(0, mid).reduce((a, b) => a + b, 0) / mid : mean;
  const currentHalfMean = n - mid > 0 ? valid.slice(mid).reduce((a, b) => a + b, 0) / (n - mid) : mean;
  const bDelta = baselineMean > 0 ? ((currentHalfMean - baselineMean) / baselineMean) * 100 : 0;
  const bDeltaGood = effectiveHigherIsBetter ? bDelta > 0 : bDelta < 0;

  // Seasonality strength (lag-1 autocorrelation proxy)
  const centered = valid.map(v => v - mean);
  let acfNum = 0, acfDen = 0;
  for (let i = 0; i < n - 1; i++) { acfNum += centered[i] * centered[i + 1]; acfDen += centered[i] * centered[i]; }
  const seasonalStrength = acfDen > 0 ? Math.abs(acfNum / acfDen) : 0;
  const seasonalLabel = seasonalStrength > 0.5 ? "Strong" : seasonalStrength > 0.25 ? "Moderate" : "Low";

  // Thirds
  const t1 = valid.slice(0, Math.floor(n / 3));
  const t2 = valid.slice(Math.floor(n / 3), Math.floor(2 * n / 3));
  const t3 = valid.slice(Math.floor(2 * n / 3));
  const t1avg = t1.length ? t1.reduce((a, b) => a + b, 0) / t1.length : 0;
  const t2avg = t2.length ? t2.reduce((a, b) => a + b, 0) / t2.length : 0;
  const t3avg = t3.length ? t3.reduce((a, b) => a + b, 0) / t3.length : 0;
  const thirdAvgs = [t1avg, t2avg, t3avg];
  const peakThird = thirdAvgs.indexOf(effectiveHigherIsBetter ? Math.max(...thirdAvgs) : Math.min(...thirdAvgs));
  const peakSegment = peakThird === 0 ? "Early period" : peakThird === 1 ? "Mid period" : "Late period";

  // Cost Impact
  const isBusinessOutcome = /revenue|conversion.?rate|^cr$|cvr|conv\.?\s*rate/i.test(label);
  const degradationRaw = curr - mean;
  const degradationPct = mean > 0 ? Math.abs(degradationRaw) / mean * 100 : 0;
  const lbl = label.toUpperCase();
  const convRatePerPct =
    /\bLCP\b|LARGEST.CONTENTFUL/.test(lbl) ? 0.7 :
    /\bFCP\b|FIRST.CONTENTFUL/.test(lbl) ? 0.4 :
    /\bINP\b|INTERACTION.TO.NEXT/.test(lbl) ? 0.3 :
    /\bTTFB\b|TIME.TO.FIRST.BYTE/.test(lbl) ? 0.3 :
    /ERROR.?RATE|ERROR\s*%/.test(lbl) ? 2 :
    /DURATION|LOAD.TIME/.test(lbl) ? 0.5 : 0;
  const isBadDirection = effectiveHigherIsBetter ? degradationRaw < 0 : degradationRaw > 0;
  const conversionImpactPct = isBadDirection ? Math.min(25, degradationPct * convRatePerPct / 100) : 0;
  const conversionNote =
    /\bLCP\b|LARGEST.CONTENTFUL/.test(lbl) ? "Each 100ms above 2.5s LCP reduces conversion ~0.7% (Google/Deloitte benchmark)." :
    /ERROR.?RATE/.test(lbl) ? "Each 1% error rate increase drives ~2% conversion drop (industry benchmark)." :
    /DURATION/.test(lbl) ? "100ms page load increase reduces conversion ~0.5% (Akamai benchmark)." : "";

  // Severity
  const panelSeverity =
    panel === "baseline" ? (Math.abs(bDelta) > 15 && !bDeltaGood ? "critical" : Math.abs(bDelta) > 8 && !bDeltaGood ? "warning" : "ok") :
    (isBusinessOutcome ? "info" : degradationPct > 20 ? "critical" : degradationPct > 10 ? "warning" : "ok");
  const severityColor: Record<string, string> = { ok: "#0D9C29", warning: "#FFC800", critical: "#E00000", info: "#4589FF" };
  const severityLabel: Record<string, string> = { ok: "OK", warning: "REVIEW", critical: "CRITICAL", info: "INFO" };

  const execSummary =
    panel === "baseline" ? (Math.abs(bDelta) < 3 ? `${label} is consistent with its earlier baseline — no significant drift.` : `${label} is ${Math.abs(bDelta).toFixed(1)}% ${bDelta > 0 ? "higher" : "lower"} than the first-half baseline.`) :
    (isBusinessOutcome ? `${label} is a business outcome metric — optimize the performance drivers below.` : conversionImpactPct > 0 ? `Estimated ~${conversionImpactPct.toFixed(1)}% conversion impact based on ${fmt(Math.max(0, degradationRaw))} deviation from mean.` : `${label} appears within normal range — minimal cost impact.`);

  const nextStep =
    panel === "baseline" ? (Math.abs(bDelta) > 8 && !bDeltaGood ? `Investigate the drift. Use a longer timeframe in Dynatrace to compare same-day or same-hour baselines.` : `Baseline is stable. No immediate action needed.`) :
    (isBusinessOutcome ? `Prioritize optimization of LCP, Error Rate, and INP — they have the highest leverage on ${label}.` : degradationPct > 10 ? `Prioritize optimization. Connect Dynatrace Business Analytics for precise revenue impact.` : `Cost impact minimal at current levels. Continue monitoring.`);

  const titles: Record<string, string> = { cost: "💰 Cost Impact", baseline: "📊 Baseline Compare" };
  const crossPanel = panel === "cost" ? "baseline" : "cost";
  const crossLabel = panel === "cost" ? "📊 Baseline" : "💰 Cost Impact";

  const exportPdf = () => {
    const w = window.open("", "_blank");
    if (!w) return;
    const sc2: Record<string, string> = { ok: "#0D9C29", warning: "#FFC800", critical: "#E00000", info: "#4589FF" };
    const panelRows = panel === "baseline" ? [
      { lbl: "Baseline avg (first half)", val: fmt(baselineMean) }, { lbl: "Current avg (second half)", val: fmt(currentHalfMean) },
      { lbl: "Change from baseline", val: `${bDelta >= 0 ? "+" : ""}${bDelta.toFixed(1)}%` }, { lbl: "Cyclical strength", val: seasonalLabel },
      { lbl: "Peak segment", val: peakSegment }, { lbl: "Early avg", val: fmt(t1avg) }, { lbl: "Mid avg", val: fmt(t2avg) }, { lbl: "Late avg", val: fmt(t3avg) },
    ].map(r => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #2a2e4a"><span style="color:#9ca3af">${r.lbl}</span><strong>${r.val}</strong></div>`).join("")
    : [
      { lbl: "Deviation from mean", val: `${degradationPct.toFixed(1)}%` },
      { lbl: "Est. conversion impact", val: conversionImpactPct > 0 ? `-${conversionImpactPct.toFixed(1)}%` : "Minimal" },
      { lbl: "Severity", val: degradationPct > 20 ? "Severe" : degradationPct > 10 ? "Moderate" : degradationPct > 3 ? "Minor" : "Negligible" },
    ].map(r => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #2a2e4a"><span style="color:#9ca3af">${r.lbl}</span><strong>${r.val}</strong></div>`).join("");
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${titles[panel]} — ${label}</title><style>*{margin:0;padding:0;box-sizing:border-box}body{background:#0f1221;color:#e8eaf0;font-family:'Segoe UI',system-ui,sans-serif;padding:32px;font-size:13px}h1{font-size:20px;margin-bottom:4px}.sub{color:#6b7280;font-size:12px;margin-bottom:20px}.badge{display:inline-block;padding:2px 10px;border-radius:12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase}.exec{padding:12px 16px;border-radius:8px;margin-bottom:16px;font-size:13px;font-weight:600}.next{padding:12px 16px;background:#1a2036;border-left:3px solid ${color};border-radius:6px;font-size:12px;color:#9ca3af}strong{color:#e8eaf0}@media print{body{background:#fff;color:#111}}</style></head><body><h1>${titles[panel]} <span class="badge" style="background:${sc2[panelSeverity]}22;color:${sc2[panelSeverity]}">${severityLabel[panelSeverity]}</span></h1><div class="sub">${label} &middot; Generated ${new Date().toLocaleString()}</div><div class="exec" style="background:${sc2[panelSeverity]}15;border-left:3px solid ${sc2[panelSeverity]}">${execSummary}</div><div class="content">${panelRows}</div><div class="next"><strong>Recommended Next Step:</strong><br>${nextStep}</div></body></html>`;
    w.document.write(html);
    w.document.close();
    setTimeout(() => w.print(), 400);
  };

  const [cbPos, setCbPos] = useState(() => ({ x: Math.max(20, window.innerWidth / 2 - 240), y: Math.max(20, window.innerHeight / 2 - 200) }));
  const [cbSizeW, setCbSizeW] = useState(0);
  const [cbSizeH, setCbSizeH] = useState(0);
  const cbDragRef = useRef<{ startX: number; startY: number; startL: number; startT: number } | null>(null);
  const cbRzRef = useRef<{ startX: number; startY: number; startW: number; startH: number; mode: "w" | "h" | "wh" } | null>(null);
  const cbContRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (cbDragRef.current) { const { startX, startY, startL, startT } = cbDragRef.current; setCbPos({ x: startL + (e.clientX - startX), y: startT + (e.clientY - startY) }); }
      if (cbRzRef.current) { const { mode, startX, startY, startW, startH } = cbRzRef.current; if (mode === "w" || mode === "wh") setCbSizeW(Math.max(340, startW + (e.clientX - startX))); if (mode === "h" || mode === "wh") setCbSizeH(Math.max(280, startH + (e.clientY - startY))); }
    };
    const onUp = () => { cbDragRef.current = null; cbRzRef.current = null; };
    window.addEventListener("mousemove", onMove); window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  return createPortal(
    <PopupWindow ref={cbContRef} style={{ position: "fixed", left: cbPos.x, top: cbPos.y, zIndex: 100010, background: "rgba(20,24,46,0.98)", border: `1px solid ${color}40`, borderRadius: 12, padding: "24px 28px", width: cbSizeW > 0 ? cbSizeW : 480, ...(cbSizeH > 0 ? { height: cbSizeH } : {}), boxShadow: "0 8px 40px rgba(0,0,0,0.5)", userSelect: "none", display: "flex", flexDirection: "column" }}>
      {historyControl}<div onMouseDown={(e) => { if ((e.target as HTMLElement).closest("button")) return; cbDragRef.current = { startX: e.clientX, startY: e.clientY, startL: cbPos.x, startT: cbPos.y }; }} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12, cursor: "move" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: "#fff" }}>{titles[panel]}</div>
            <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 10, background: `${severityColor[panelSeverity]}20`, color: severityColor[panelSeverity], letterSpacing: "0.5px", textTransform: "uppercase" as const }}>{severityLabel[panelSeverity]}</span>
          </div>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.5)" }}>{label}</div>
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <button onClick={exportPdf} style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 6, color: "#4589FF", padding: "4px 10px", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>📄 PDF</button>
          <PopupCloseButton onClick={onClose} style={{ background: "rgba(128,128,128,0.2)", border: "1px solid rgba(128,128,128,0.3)", borderRadius: 6, color: "#fff", padding: "4px 10px", cursor: "pointer", fontSize: 13 }}>✕</PopupCloseButton>
        </div>
      </div>
      <div style={{ padding: "8px 12px", marginBottom: 14, background: `${severityColor[panelSeverity]}12`, borderLeft: `3px solid ${severityColor[panelSeverity]}`, borderRadius: 6, fontSize: 12, fontWeight: 600, color: "rgba(255,255,255,0.85)", lineHeight: 1.5 }}>
        {execSummary}
      </div>
      <div style={{ overflowY: "auto", ...(cbSizeH > 0 ? { flex: 1 } : { maxHeight: "55vh" }) }}>

        {panel === "baseline" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ padding: "10px 12px", background: "rgba(255,255,255,0.04)", borderRadius: 8 }}>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", marginBottom: 8 }}>Period Comparison (First Half vs Second Half)</div>
              {[
                { label: "Baseline avg (first half)", value: fmt(baselineMean), col: "rgba(255,255,255,0.7)" },
                { label: "Current avg (second half)", value: fmt(currentHalfMean), col: color },
                { label: "Change from baseline", value: `${bDelta >= 0 ? "+" : ""}${bDelta.toFixed(1)}%`, col: Math.abs(bDelta) < 3 ? "rgba(255,255,255,0.6)" : bDeltaGood ? "#0D9C29" : "#E00000" },
                { label: "Data stability", value: seasonalLabel, col: "rgba(255,255,255,0.6)" },
              ].map((r, i) => (
                <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderBottom: i < 3 ? "1px solid rgba(255,255,255,0.06)" : "none" }}>
                  <span style={{ fontSize: 12, color: "rgba(255,255,255,0.55)" }}>{r.label}</span>
                  <span style={{ fontSize: 13, fontWeight: 700, color: r.col }}>{r.value}</span>
                </div>
              ))}
            </div>
            <div style={{ padding: "10px 12px", background: "rgba(255,255,255,0.04)", borderRadius: 8 }}>
              <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", marginBottom: 8 }}>Period Segments</div>
              {[
                { label: "Cyclical strength", value: seasonalLabel, col: seasonalStrength > 0.3 ? "#FFC800" : "rgba(255,255,255,0.6)" },
                { label: "Peak segment", value: peakSegment, col: "rgba(255,255,255,0.7)" },
                { label: "Early period avg", value: fmt(t1avg), col: "rgba(255,255,255,0.6)" },
                { label: "Mid period avg", value: fmt(t2avg), col: "rgba(255,255,255,0.6)" },
                { label: "Late period avg", value: fmt(t3avg), col: "rgba(255,255,255,0.6)" },
              ].map((r, i) => (
                <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderBottom: i < 4 ? "1px solid rgba(255,255,255,0.06)" : "none" }}>
                  <span style={{ fontSize: 12, color: "rgba(255,255,255,0.55)" }}>{r.label}</span>
                  <span style={{ fontSize: 13, fontWeight: 700, color: r.col }}>{r.value}</span>
                </div>
              ))}
            </div>
            <div style={{ padding: "10px 12px", background: "rgba(69,137,255,0.06)", borderRadius: 8, fontSize: 12, color: "rgba(255,255,255,0.55)", lineHeight: 1.6 }}>
              {Math.abs(bDelta) < 3 ? `${label} is consistent with its earlier baseline — no significant drift detected.` : bDeltaGood ? `${label} has ${effectiveHigherIsBetter ? "improved" : "decreased"} ${Math.abs(bDelta).toFixed(1)}% vs baseline.` : `${label} has ${effectiveHigherIsBetter ? "declined" : "increased"} ${Math.abs(bDelta).toFixed(1)}% vs baseline. Investigate root cause.`}
            </div>
          </div>
        )}

        {panel === "cost" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ padding: "10px 12px", background: "rgba(255,200,0,0.06)", border: "1px solid rgba(255,200,0,0.2)", borderRadius: 8, fontSize: 12, color: "rgba(255,255,255,0.65)", lineHeight: 1.6 }}>
              {isBusinessOutcome ? `${label} is a business outcome metric. The analysis below identifies which performance metrics drive it most.` : "Estimates based on industry benchmarks. Connect revenue data in Dynatrace Business Analytics for precision."}
            </div>
            {isBusinessOutcome ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", padding: "0 2px" }}>Top performance drivers for {label}</div>
                {[
                  { metric: "LCP (Page Load Speed)", impact: "High", note: "Each 100ms above 2.5s reduces conversion ~0.7%", col: "#E00000" },
                  { metric: "Error Rate", impact: "High", note: "Each 1% error rate increase → ~2% conversion drop", col: "#E00000" },
                  { metric: "INP (Interactivity)", impact: "Medium", note: "Slow interactions reduce task completion rate", col: "#FFC800" },
                  { metric: "TTFB", impact: "Medium", note: "High TTFB inflates all downstream timings", col: "#FFC800" },
                  { metric: "Apdex / Satisfaction", impact: "Medium", note: "Low Apdex correlates with early abandonment", col: "#FFC800" },
                ].map((r, i) => (
                  <div key={i} style={{ padding: "8px 12px", background: "rgba(255,255,255,0.04)", borderRadius: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 2 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, color: "#fff" }}>{r.metric}</span>
                      <span style={{ fontSize: 11, fontWeight: 700, color: r.col }}>{r.impact}</span>
                    </div>
                    <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)" }}>{r.note}</div>
                  </div>
                ))}
              </div>
            ) : (
              <>
                <div style={{ padding: "10px 12px", background: "rgba(255,255,255,0.04)", borderRadius: 8 }}>
                  <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", marginBottom: 8 }}>Metric Deviation vs Mean</div>
                  {[
                    { label: "Current value", value: fmt(curr), col: color },
                    { label: "Period mean", value: fmt(mean), col: "rgba(255,255,255,0.7)" },
                    { label: "Deviation from mean", value: `${degradationRaw >= 0 ? "+" : ""}${degradationPct.toFixed(1)}%`, col: isBadDirection ? "#E00000" : "#0D9C29" },
                    { label: "Est. conversion impact", value: conversionImpactPct > 0 ? `-${conversionImpactPct.toFixed(1)}%` : "Minimal", col: conversionImpactPct > 5 ? "#E00000" : conversionImpactPct > 2 ? "#FFC800" : "#0D9C29" },
                    { label: "Severity", value: degradationPct > 20 ? "Severe" : degradationPct > 10 ? "Moderate" : degradationPct > 3 ? "Minor" : "Negligible", col: degradationPct > 20 ? "#E00000" : degradationPct > 10 ? "#FFC800" : "#0D9C29" },
                    { label: "Peak-to-mean ratio", value: mean > 0 ? `${(pMax / mean).toFixed(1)}x` : "N/A", col: pMax > mean * 3 ? "#E00000" : pMax > mean * 1.5 ? "#FFC800" : "#0D9C29" },
                  ].map((r, i) => (
                    <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderBottom: i < 5 ? "1px solid rgba(255,255,255,0.06)" : "none" }}>
                      <span style={{ fontSize: 12, color: "rgba(255,255,255,0.55)" }}>{r.label}</span>
                      <span style={{ fontSize: 13, fontWeight: 700, color: r.col }}>{r.value}</span>
                    </div>
                  ))}
                </div>
                {conversionNote && <div style={{ padding: "10px 12px", background: "rgba(255,255,255,0.04)", borderRadius: 8, fontSize: 12, color: "rgba(255,255,255,0.55)", lineHeight: 1.6 }}><span style={{ color: "rgba(255,255,255,0.75)", fontWeight: 600 }}>Benchmark: </span>{conversionNote}</div>}
              </>
            )}
          </div>
        )}

        {valid.length >= 4 && panel === "baseline" && (() => {
          const mn = Math.min(...valid), mx = Math.max(...valid), rng = mx - mn || 1;
          const pts = valid.map((d, i) => `${(i / (valid.length - 1) * 100).toFixed(1)},${(100 - (d - mn) / rng * 100).toFixed(1)}`).join(" ");
          return (
            <div style={{ marginTop: 10, padding: "8px 12px", background: "rgba(255,255,255,0.03)", borderRadius: 8 }}>
              <div style={{ fontSize: 9, opacity: 0.35, textTransform: "uppercase" as const, letterSpacing: "0.05em", marginBottom: 4 }}>Period trend</div>
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{ width: "100%", height: 36, display: "block" }}>
                <polyline points={pts} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
              </svg>
            </div>
          );
        })()}

      </div>
      <div style={{ marginTop: 12, padding: "10px 14px", background: `${color}10`, borderLeft: `3px solid ${color}`, borderRadius: 6 }}>
        <div style={{ fontSize: 10, fontWeight: 700, color, textTransform: "uppercase" as const, letterSpacing: "0.5px", marginBottom: 4 }}>Recommended Next Step</div>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", lineHeight: 1.5 }}>{nextStep}</div>
      </div>

        {onOpenPanel && (
          <div style={{ marginTop: 10, display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button onClick={() => onOpenPanel(crossPanel as "cost" | "baseline")} style={{ background: "rgba(128,128,128,0.1)", border: "1px solid rgba(128,128,128,0.25)", borderRadius: 6, color: "rgba(255,255,255,0.6)", padding: "4px 10px", cursor: "pointer", fontSize: 11 }}>{crossLabel}</button>
          </div>
        )}
      {/* Right-edge resize handle */}
      <div onMouseDown={(e) => { e.stopPropagation(); cbRzRef.current = { startX: e.clientX, startY: e.clientY, startW: (cbContRef.current?.offsetWidth ?? cbSizeW) || 480, startH: (cbContRef.current?.offsetHeight ?? cbSizeH) || 400, mode: "w" }; }} style={{ position: "absolute", top: 40, bottom: 20, right: 0, width: 6, cursor: "ew-resize" }} />
      {/* Corner resize handle */}
      <div onMouseDown={(e) => { e.stopPropagation(); cbRzRef.current = { startX: e.clientX, startY: e.clientY, startW: (cbContRef.current?.offsetWidth ?? cbSizeW) || 480, startH: (cbContRef.current?.offsetHeight ?? cbSizeH) || 400, mode: "wh" }; }} style={{ position: "absolute", right: 0, bottom: 0, width: 16, height: 16, cursor: "nwse-resize", display: "flex", alignItems: "flex-end", justifyContent: "flex-end", padding: 2 }}>
        <svg width={10} height={10} viewBox="0 0 10 10"><path d="M9 1L1 9M5 1L1 5M9 5L5 9" stroke="rgba(255,255,255,0.3)" strokeWidth={1.5} strokeLinecap="round" /></svg>
      </div>
    </PopupWindow>,
    document.body
  );
}

// ─── Entity Impact Overlay ────────────────────────────────────────────────────
// Adapted from UserJourney KpiPanelOverlay (panel === "impact")

function exportImpactPdf(label: string, curr: number, pMax: number, pMin: number, mean: number, trendLabel: string, stabilityLabel: string, execSummary: string, nextStep: string, color: string) {
  const w = window.open("", "_blank");
  if (!w) return;
  const fmt = (v: number) => v >= 1000000 ? `${(v/1000000).toFixed(1)}M` : v >= 1000 ? `${(v/1000).toFixed(1)}k` : v >= 10 ? v.toFixed(0) : v.toFixed(2);
  const rows = [
    { label: "Current value", value: fmt(curr) }, { label: "Peak (period)", value: fmt(pMax) },
    { label: "Trough (period)", value: fmt(pMin) }, { label: "Mean (period)", value: fmt(mean) },
    { label: "Recent trend", value: trendLabel }, { label: "Data stability", value: stabilityLabel },
  ].map(r => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #2a2e4a"><span style="color:#9ca3af">${r.label}</span><strong>${r.value}</strong></div>`).join("");
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Impact Analysis - ${label}</title><style>body{font-family:'Segoe UI',system-ui,sans-serif;background:#0f1221;color:#e8eaf0;padding:32px;font-size:13px}h1{margin-bottom:4px}strong{color:#e8eaf0}@media print{body{background:#fff;color:#111}strong{color:#111}}</style></head><body><h1>Impact Analysis</h1><p style="color:#6b7280;font-size:12px;margin-bottom:20px">${label} - Generated ${new Date().toLocaleString()}</p><div style="padding:10px 14px;background:#1a2036;border-left:3px solid ${color};border-radius:6px;margin-bottom:16px;font-size:13px;font-weight:600">${execSummary}</div><div style="margin-bottom:16px">${rows}</div><div style="padding:10px 14px;background:#1a2036;border-left:3px solid ${color};border-radius:6px;font-size:12px;color:#9ca3af"><strong style="display:block;margin-bottom:4px">Recommended Next Step:</strong>${nextStep}</div></body></html>`;
  w.document.write(html);
  w.document.close();
  setTimeout(() => w.print(), 400);
}

interface EntityImpactOverlayProps {
  label: string;
  rawValue: number;
  sparkline: number[];
  color?: string;
  effectiveHigherIsBetter: boolean;
  onClose: () => void;
}

function EntityImpactOverlay({ label, rawValue, sparkline, color = "#4589FF", effectiveHigherIsBetter, onClose }: EntityImpactOverlayProps) {
  const valid = sparkline.filter((v) => isFinite(v) && v != null);
  const mean = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : 0;
  const std = valid.length > 1 ? Math.sqrt(valid.reduce((a, v) => a + (v - mean) ** 2, 0) / valid.length) : 0;
  const curr = rawValue;
  const deviation = std > 0 ? (curr - mean) / std : 0;
  const pMin = valid.length ? Math.min(...valid) : 0;
  const pMax = valid.length ? Math.max(...valid) : 0;
  const lastFew = valid.slice(-4);
  const recentTrend = lastFew.length >= 2 ? (lastFew[lastFew.length - 1] - lastFew[0]) / (lastFew[0] || 1) * 100 : 0;
  const trendLabel = Math.abs(recentTrend) < 3 ? "Stable" : recentTrend > 0 ? (effectiveHigherIsBetter ? "Improving ↑" : "Worsening ↑") : (effectiveHigherIsBetter ? "Declining ↓" : "Improving ↓");
  const trendColor = recentTrend > 0 && effectiveHigherIsBetter ? "#0D9C29" : recentTrend < 0 && !effectiveHigherIsBetter ? "#0D9C29" : Math.abs(recentTrend) < 3 ? "rgba(255,255,255,0.6)" : "#E00000";
  const cv = mean > 0 ? std / Math.abs(mean) : 0;
  const stabilityLabel = cv < 0.05 ? "Very stable" : cv < 0.15 ? "Stable" : cv < 0.3 ? "Moderate variability" : "High variability";
  const fmt = (v: number) => v >= 1000000 ? `${(v/1000000).toFixed(1)}M` : v >= 1000 ? `${(v/1000).toFixed(1)}k` : v >= 10 ? v.toFixed(0) : v.toFixed(2);
  const panelSeverity = Math.abs(deviation) > 2 ? "critical" : Math.abs(deviation) > 1 ? "warning" : "ok";
  const sevColor: Record<string, string> = { ok: "#0D9C29", warning: "#FFC800", critical: "#E00000" };
  const sevLabel: Record<string, string> = { ok: "OK", warning: "REVIEW", critical: "CRITICAL" };
  const execSummary = Math.abs(deviation) < 0.5 ? `${label} is within normal range — stable at ${fmt(curr)}.` : `${label} is ${Math.abs(deviation).toFixed(1)}σ ${deviation > 0 ? "above" : "below"} the period mean${effectiveHigherIsBetter === (deviation > 0) ? ", trending positively" : ", trending negatively"}.`;
  const nextStep = Math.abs(deviation) > 2 ? `Investigate root cause — open Diagnose or check Dimension breakdown for anomalous segments.` : Math.abs(deviation) > 1 ? `Monitor closely. Consider setting a Dynatrace alert for ${label}.` : `No immediate action needed. Continue monitoring with existing alerts.`;

  const [iPos, setIPos] = useState(() => ({ x: Math.max(20, window.innerWidth / 2 - 240), y: Math.max(20, window.innerHeight / 2 - 200) }));
  const [iSizeW, setISizeW] = useState(0);
  const [iSizeH, setISizeH] = useState(0);
  const iDragRef = useRef<{ startX: number; startY: number; startL: number; startT: number } | null>(null);
  const iRzRef = useRef<{ startX: number; startY: number; startW: number; startH: number; mode: "w" | "h" | "wh" } | null>(null);
  const iContRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (iDragRef.current) { const { startX, startY, startL, startT } = iDragRef.current; setIPos({ x: startL + (e.clientX - startX), y: startT + (e.clientY - startY) }); }
      if (iRzRef.current) { const { mode, startX, startY, startW, startH } = iRzRef.current; if (mode === "w" || mode === "wh") setISizeW(Math.max(340, startW + (e.clientX - startX))); if (mode === "h" || mode === "wh") setISizeH(Math.max(280, startH + (e.clientY - startY))); }
    };
    const onUp = () => { iDragRef.current = null; iRzRef.current = null; };
    window.addEventListener("mousemove", onMove); window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  return createPortal(
    <PopupWindow ref={iContRef} style={{ position: "fixed", left: iPos.x, top: iPos.y, zIndex: 100010, background: "rgba(20,24,46,0.98)", border: `1px solid ${color}40`, borderRadius: 12, padding: "24px 28px", width: iSizeW > 0 ? iSizeW : 480, ...(iSizeH > 0 ? { height: iSizeH } : {}), boxShadow: "0 8px 40px rgba(0,0,0,0.5)", userSelect: "none", display: "flex", flexDirection: "column" }}>
      <div onMouseDown={(e) => { if ((e.target as HTMLElement).closest("button")) return; iDragRef.current = { startX: e.clientX, startY: e.clientY, startL: iPos.x, startT: iPos.y }; }} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12, cursor: "move" }}>
        <div style={{ minWidth: 0, flex: 1, marginRight: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4, flexWrap: "wrap" as const }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: "#fff" }}>&#x1F465; Impact Analysis</div>
            <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 10, background: `${sevColor[panelSeverity]}20`, color: sevColor[panelSeverity], letterSpacing: "0.5px", textTransform: "uppercase" as const }}>{sevLabel[panelSeverity]}</span>
          </div>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.5)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</div>
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexShrink: 0 }}>
          <button onClick={() => exportImpactPdf(label, curr, pMax, pMin, mean, trendLabel, stabilityLabel, execSummary, nextStep, color)} style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 6, color: "#4589FF", padding: "4px 10px", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>&#x1F4C4; PDF</button>
          <PopupCloseButton onClick={onClose} style={{ background: "rgba(128,128,128,0.2)", border: "1px solid rgba(128,128,128,0.3)", borderRadius: 6, color: "#fff", padding: "4px 10px", cursor: "pointer", fontSize: 13 }}>&#x2715;</PopupCloseButton>
        </div>
      </div>
      <div style={{ padding: "8px 12px", marginBottom: 14, background: `${sevColor[panelSeverity]}12`, borderLeft: `3px solid ${sevColor[panelSeverity]}`, borderRadius: 6, fontSize: 12, fontWeight: 600, color: "rgba(255,255,255,0.85)", lineHeight: 1.5 }}>
        {execSummary}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 10, overflowY: "auto", ...(iSizeH > 0 ? { flex: 1 } : { maxHeight: "55vh" }) }}>
        {[
          { label: "Current value", value: fmt(curr), col: color },
          { label: "Peak (period)", value: fmt(pMax), col: effectiveHigherIsBetter ? "#0D9C29" : "#E00000" },
          { label: "Trough (period)", value: fmt(pMin), col: effectiveHigherIsBetter ? "#E00000" : "#0D9C29" },
          { label: "Mean (period)", value: fmt(mean), col: "rgba(255,255,255,0.7)" },
          { label: "Recent trend", value: trendLabel, col: trendColor },
          { label: "Data stability", value: stabilityLabel, col: "rgba(255,255,255,0.6)" },
        ].map((r, i) => (
          <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "8px 12px", background: "rgba(255,255,255,0.04)", borderRadius: 8 }}>
            <span style={{ fontSize: 12, color: "rgba(255,255,255,0.55)" }}>{r.label}</span>
            <span style={{ fontSize: 13, fontWeight: 700, color: r.col }}>{r.value}</span>
          </div>
        ))}
        <div style={{ marginTop: 6, padding: "10px 12px", background: "rgba(69,137,255,0.06)", borderRadius: 8, fontSize: 12, color: "rgba(255,255,255,0.55)", lineHeight: 1.6 }}>
          {effectiveHigherIsBetter ? `Higher ${label} positively impacts user outcomes and revenue.` : `Lower ${label} indicates a better user experience.`}{" "}Current value is {Math.abs(deviation) < 0.5 ? "within" : deviation > 0 ? "above" : "below"} the period mean.
        </div>
      </div>
      <div style={{ marginTop: 12, padding: "10px 14px", background: `${color}10`, borderLeft: `3px solid ${color}`, borderRadius: 6 }}>
        <div style={{ fontSize: 10, fontWeight: 700, color, textTransform: "uppercase" as const, letterSpacing: "0.5px", marginBottom: 4 }}>Recommended Next Step</div>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", lineHeight: 1.5 }}>{nextStep}</div>
      </div>
      {/* Right-edge resize handle */}
      <div onMouseDown={(e) => { e.stopPropagation(); iRzRef.current = { startX: e.clientX, startY: e.clientY, startW: (iContRef.current?.offsetWidth ?? iSizeW) || 480, startH: (iContRef.current?.offsetHeight ?? iSizeH) || 400, mode: "w" }; }} style={{ position: "absolute", top: 40, bottom: 20, right: 0, width: 6, cursor: "ew-resize" }} />
      {/* Corner resize handle */}
      <div onMouseDown={(e) => { e.stopPropagation(); iRzRef.current = { startX: e.clientX, startY: e.clientY, startW: (iContRef.current?.offsetWidth ?? iSizeW) || 480, startH: (iContRef.current?.offsetHeight ?? iSizeH) || 400, mode: "wh" }; }} style={{ position: "absolute", right: 0, bottom: 0, width: 16, height: 16, cursor: "nwse-resize", display: "flex", alignItems: "flex-end", justifyContent: "flex-end", padding: 2 }}>
        <svg width={10} height={10} viewBox="0 0 10 10"><path d="M9 1L1 9M5 1L1 5M9 5L5 9" stroke="rgba(255,255,255,0.3)" strokeWidth={1.5} strokeLinecap="round" /></svg>
      </div>
    </PopupWindow>,
    document.body
  );
}

// ─── Entity Anomaly Overlay ───────────────────────────────────────────────────
// Adapted from UserJourney KpiPanelOverlay (panel === "anomaly")

function exportAnomalyPdf(label: string, curr: number, mean: number, std: number, deviation: number, anomalyStatus: { label: string; color: string }, execSummary: string, nextStep: string, color: string) {
  const w = window.open("", "_blank");
  if (!w) return;
  const fmt = (v: number) => v >= 1000000 ? `${(v/1000000).toFixed(1)}M` : v >= 1000 ? `${(v/1000).toFixed(1)}k` : v >= 10 ? v.toFixed(0) : v.toFixed(2);
  const rows = [
    { label: "Status", value: anomalyStatus.label }, { label: "Deviation", value: `${deviation >= 0 ? "+" : ""}${deviation.toFixed(2)}σ` },
    { label: "Historical mean", value: fmt(mean) }, { label: "Normal range", value: `${fmt(Math.max(0, mean - std))} to ${fmt(mean + std)}` },
    { label: "Current value", value: fmt(curr) },
  ].map(r => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid #2a2e4a"><span style="color:#9ca3af">${r.label}</span><strong>${r.value}</strong></div>`).join("");
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Anomaly Detection - ${label}</title><style>body{font-family:'Segoe UI',system-ui,sans-serif;background:#0f1221;color:#e8eaf0;padding:32px;font-size:13px}h1{margin-bottom:4px}strong{color:#e8eaf0}@media print{body{background:#fff;color:#111}strong{color:#111}}</style></head><body><h1>Anomaly Detection</h1><p style="color:#6b7280;font-size:12px;margin-bottom:20px">${label} - Generated ${new Date().toLocaleString()}</p><div style="padding:10px 14px;background:#1a2036;border-left:3px solid ${anomalyStatus.color};border-radius:6px;margin-bottom:16px;font-size:13px;font-weight:600">${execSummary}</div><div style="margin-bottom:16px">${rows}</div><div style="padding:10px 14px;background:#1a2036;border-left:3px solid ${color};border-radius:6px;font-size:12px;color:#9ca3af"><strong style="display:block;margin-bottom:4px">Recommended Next Step:</strong>${nextStep}</div></body></html>`;
  w.document.write(html);
  w.document.close();
  setTimeout(() => w.print(), 400);
}

interface EntityAnomalyOverlayProps {
  label: string;
  rawValue: number;
  sparkline: number[];
  color?: string;
  effectiveHigherIsBetter: boolean;
  onClose: () => void;
  historyControl?: React.ReactNode;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
function EntityAnomalyOverlay({ label, rawValue, sparkline, color = "#4589FF", effectiveHigherIsBetter: _hib, onClose, historyControl }: EntityAnomalyOverlayProps) {
  const valid = sparkline.filter((v) => isFinite(v) && v != null);
  const mean = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : 0;
  const std = valid.length > 1 ? Math.sqrt(valid.reduce((a, v) => a + (v - mean) ** 2, 0) / valid.length) : 0;
  const curr = rawValue;
  const deviation = std > 0 ? (curr - mean) / std : 0;
  const anomalyStatus = Math.abs(deviation) < 1 ? { label: "Normal", color: "#0D9C29" } : Math.abs(deviation) < 2 ? { label: "Slightly Elevated", color: "#FFC800" } : { label: "Anomalous", color: "#E00000" };
  const fmt = (v: number) => v >= 1000000 ? `${(v/1000000).toFixed(1)}M` : v >= 1000 ? `${(v/1000).toFixed(1)}k` : v >= 10 ? v.toFixed(0) : v.toFixed(2);
  const panelSeverity = anomalyStatus.label === "Anomalous" ? "critical" : anomalyStatus.label !== "Normal" ? "warning" : "ok";
  const sevColor: Record<string, string> = { ok: "#0D9C29", warning: "#FFC800", critical: "#E00000" };
  const sevLabel: Record<string, string> = { ok: "OK", warning: "REVIEW", critical: "CRITICAL" };
  const execSummary = `${label} is ${anomalyStatus.label} — ${Math.abs(deviation).toFixed(2)}σ from the period mean.`;
  const nextStep = anomalyStatus.label === "Anomalous" ? `Investigate immediately — check Dimension breakdown for geo/browser segments and open Diagnose for pattern correlation.` : anomalyStatus.label !== "Normal" ? `Monitor for continued movement. Set an alert at ${fmt(Math.max(0, mean + 2 * std))} to catch escalation early.` : `No action needed. ${label} is behaving normally.`;

  const [anPos, setAnPos] = useState(() => ({ x: Math.max(20, window.innerWidth / 2 - 240), y: Math.max(20, window.innerHeight / 2 - 200) }));
  const [anSizeW, setAnSizeW] = useState(0);
  const [anSizeH, setAnSizeH] = useState(0);
  const anDragRef = useRef<{ startX: number; startY: number; startL: number; startT: number } | null>(null);
  const anRzRef = useRef<{ startX: number; startY: number; startW: number; startH: number; mode: "w" | "h" | "wh" } | null>(null);
  const anContRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (anDragRef.current) { const { startX, startY, startL, startT } = anDragRef.current; setAnPos({ x: startL + (e.clientX - startX), y: startT + (e.clientY - startY) }); }
      if (anRzRef.current) { const { mode, startX, startY, startW, startH } = anRzRef.current; if (mode === "w" || mode === "wh") setAnSizeW(Math.max(340, startW + (e.clientX - startX))); if (mode === "h" || mode === "wh") setAnSizeH(Math.max(280, startH + (e.clientY - startY))); }
    };
    const onUp = () => { anDragRef.current = null; anRzRef.current = null; };
    window.addEventListener("mousemove", onMove); window.addEventListener("mouseup", onUp);
    return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
  }, []);

  return createPortal(
    <PopupWindow ref={anContRef} style={{ position: "fixed", left: anPos.x, top: anPos.y, zIndex: 100010, background: "rgba(20,24,46,0.98)", border: `1px solid ${color}40`, borderRadius: 12, padding: "24px 28px", width: anSizeW > 0 ? anSizeW : 480, ...(anSizeH > 0 ? { height: anSizeH } : {}), boxShadow: "0 8px 40px rgba(0,0,0,0.5)", userSelect: "none", display: "flex", flexDirection: "column" }}>
      {historyControl}<div onMouseDown={(e) => { if ((e.target as HTMLElement).closest("button")) return; anDragRef.current = { startX: e.clientX, startY: e.clientY, startL: anPos.x, startT: anPos.y }; }} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12, cursor: "move" }}>
        <div style={{ minWidth: 0, flex: 1, marginRight: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4, flexWrap: "wrap" as const }}>
            <div style={{ fontSize: 16, fontWeight: 700, color: "#fff" }}>&#x1F50D; Anomaly Detection</div>
            <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 8px", borderRadius: 10, background: `${sevColor[panelSeverity]}20`, color: sevColor[panelSeverity], letterSpacing: "0.5px", textTransform: "uppercase" as const }}>{sevLabel[panelSeverity]}</span>
          </div>
          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.5)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</div>
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexShrink: 0 }}>
          <button onClick={() => exportAnomalyPdf(label, curr, mean, std, deviation, anomalyStatus, execSummary, nextStep, color)} style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 6, color: "#4589FF", padding: "4px 10px", cursor: "pointer", fontSize: 12, fontWeight: 600 }}>&#x1F4C4; PDF</button>
          <PopupCloseButton onClick={onClose} style={{ background: "rgba(128,128,128,0.2)", border: "1px solid rgba(128,128,128,0.3)", borderRadius: 6, color: "#fff", padding: "4px 10px", cursor: "pointer", fontSize: 13 }}>&#x2715;</PopupCloseButton>
        </div>
      </div>
      <div style={{ padding: "8px 12px", marginBottom: 14, background: `${anomalyStatus.color}12`, borderLeft: `3px solid ${anomalyStatus.color}`, borderRadius: 6, fontSize: 12, fontWeight: 600, color: "rgba(255,255,255,0.85)", lineHeight: 1.5 }}>
        {execSummary}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 10, overflowY: "auto", ...(anSizeH > 0 ? { flex: 1 } : { maxHeight: "55vh" }) }}>
        <div style={{ display: "flex", justifyContent: "center", marginBottom: 4 }}>
          <div style={{ textAlign: "center", padding: "12px 20px", borderRadius: 10, background: `${anomalyStatus.color}18`, border: `1px solid ${anomalyStatus.color}40` }}>
            <div style={{ fontSize: 22, fontWeight: 800, color: anomalyStatus.color }}>{anomalyStatus.label}</div>
            <div style={{ fontSize: 12, color: "rgba(255,255,255,0.5)", marginTop: 2 }}>{Math.abs(deviation).toFixed(2)}&sigma; from mean</div>
          </div>
        </div>
        {[
          { label: "Current value", value: fmt(curr), col: color },
          { label: "Historical mean", value: fmt(mean), col: "rgba(255,255,255,0.7)" },
          { label: "Std deviation (±1σ)", value: `±${fmt(std)}`, col: "rgba(255,255,255,0.6)" },
          { label: "Normal range", value: `${fmt(Math.max(0, mean - std))} – ${fmt(mean + std)}`, col: "#0D9C29" },
          { label: "Deviation", value: `${deviation >= 0 ? "+" : ""}${deviation.toFixed(2)}σ`, col: anomalyStatus.color },
        ].map((r, i) => (
          <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "8px 12px", background: "rgba(255,255,255,0.04)", borderRadius: 8 }}>
            <span style={{ fontSize: 12, color: "rgba(255,255,255,0.55)" }}>{r.label}</span>
            <span style={{ fontSize: 13, fontWeight: 700, color: r.col }}>{r.value}</span>
          </div>
        ))}
        <div style={{ marginTop: 4, padding: "10px 12px", background: "rgba(69,137,255,0.06)", borderRadius: 8, fontSize: 12, color: "rgba(255,255,255,0.55)", lineHeight: 1.6 }}>
          {Math.abs(deviation) < 1 ? `${label} is behaving normally for this timeframe. No action needed.` : Math.abs(deviation) < 2 ? `${label} shows slight deviation. Monitor for continued movement.` : `${label} is significantly outside the normal range. Investigate potential causes.`}
        </div>
      </div>
      <div style={{ marginTop: 12, padding: "10px 14px", background: `${color}10`, borderLeft: `3px solid ${color}`, borderRadius: 6 }}>
        <div style={{ fontSize: 10, fontWeight: 700, color, textTransform: "uppercase" as const, letterSpacing: "0.5px", marginBottom: 4 }}>Recommended Next Step</div>
        <div style={{ fontSize: 12, color: "rgba(255,255,255,0.7)", lineHeight: 1.5 }}>{nextStep}</div>
      </div>
      {/* Right-edge resize handle */}
      <div onMouseDown={(e) => { e.stopPropagation(); anRzRef.current = { startX: e.clientX, startY: e.clientY, startW: (anContRef.current?.offsetWidth ?? anSizeW) || 480, startH: (anContRef.current?.offsetHeight ?? anSizeH) || 400, mode: "w" }; }} style={{ position: "absolute", top: 40, bottom: 20, right: 0, width: 6, cursor: "ew-resize" }} />
      {/* Corner resize handle */}
      <div onMouseDown={(e) => { e.stopPropagation(); anRzRef.current = { startX: e.clientX, startY: e.clientY, startW: (anContRef.current?.offsetWidth ?? anSizeW) || 480, startH: (anContRef.current?.offsetHeight ?? anSizeH) || 400, mode: "wh" }; }} style={{ position: "absolute", right: 0, bottom: 0, width: 16, height: 16, cursor: "nwse-resize", display: "flex", alignItems: "flex-end", justifyContent: "flex-end", padding: 2 }}>
        <svg width={10} height={10} viewBox="0 0 10 10"><path d="M9 1L1 9M5 1L1 5M9 5L5 9" stroke="rgba(255,255,255,0.3)" strokeWidth={1.5} strokeLinecap="round" /></svg>
      </div>
    </PopupWindow>,
    document.body
  );
}

// ─── Row shape ───────────────────────────────────────────────────────────────

interface EntityRow {
  entityId: string;
  entityName?: string;
  appEntityId?: string;
  displayName: string;
  dimensionField: string;
  dimensionValue: string;
  sub?: string;
  avgValue: number;
  prevValue?: number;
  sessions?: number;
  requestCount?: number;
}

// ─── FTR Sparkline ───────────────────────────────────────────────────────────

function FtrSparkline({ metricKey, metricLabel, cfg, row, metric, execute }: {
  metricKey: string; metricLabel: string; cfg: EntityConfig; row: EntityRow;
  metric: HeatMetricConfig | undefined; execute: ReturnType<typeof useDetailQuery>;
}) {
  const [values, setValues] = useState<number[] | null>(null);
  useEffect(() => {
    let active = true;
    fetchRowSparkline(metricKey, metricLabel, cfg, row, 1, 5, metric, execute)
      .then(v => { if (active) setValues(v); })
      .catch(() => { if (active) setValues([]); });
    return () => { active = false; };
  }, [metricKey, metricLabel, row.dimensionValue, metric?.label]);
  if (!values?.length) return null;
  const max = Math.max(...values.filter(isFinite));
  const min = Math.min(...values.filter(isFinite));
  const range = max - min || 1;
  const pts = values.map((v, i) =>
    `${(i / Math.max(values.length - 1, 1)) * 76},${22 - ((isFinite(v) ? v - min : 0) / range) * 18}`
  ).join(" ");
  return (
    <svg width={80} height={24} style={{ flexShrink: 0, opacity: 0.65 }}>
      <polyline points={pts} fill="none" stroke="#4589FF" strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

// ─── DQL Sparkline (mobile / custom DQL metrics) ─────────────────────────────

function DqlFtrSparkline({ metric, rowName, from, to, execute }: {
  metric: HeatMetricConfig;
  rowName: string;
  from: string;
  to: string;
  execute: ReturnType<typeof useDetailQuery>;
}) {
  const [values, setValues] = useState<number[] | null>(null);
  const historyQuery = metric.drilldownHistoryQuery?.trim();
  useEffect(() => {
    if (!historyQuery) return;
    let active = true;
    let query: string;
    try {
      let sparklineFrom = from;
      let sparklineTo = to;
      try {
        const endMs = resolveDqlTimeframeEnd(to);
        sparklineFrom = `"${new Date(endMs - 86400000).toISOString()}"`;
        sparklineTo = `"${new Date(endMs).toISOString()}"`;
      } catch { /* keep original range */ }
      query = buildDqlDetailQuery(historyQuery, rowName, sparklineFrom, sparklineTo, "5m", metric);
    }
    catch { return; }
    execute(query).then(records => {
      if (!active) return;
      const raw = records[0]?.value;
      if (Array.isArray(raw)) {
        const nums = (raw as unknown[]).map(v => v == null ? NaN : Number(v)).filter(isFinite);
        if (nums.length >= 2) setValues(nums);
      }
    }).catch(() => { if (active) setValues([]); });
    return () => { active = false; };
  }, [historyQuery, rowName, from, to]);
  if (!values?.length) return null;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const range = max - min || 1;
  const pts = values.map((v, i) =>
    `${(i / Math.max(values.length - 1, 1)) * 76},${22 - ((v - min) / range) * 18}`
  ).join(" ");
  return (
    <svg width={80} height={24} style={{ flexShrink: 0, opacity: 0.65 }}>
      <polyline points={pts} fill="none" stroke="#4589FF" strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

// ─── Component ───────────────────────────────────────────────────────────────

interface ExploreModalProps {
  metricKey: string;
  metricLabel: string;
  personaLabel?: string;
  from: string;
  to: string;
  bucketFrom?: string;
  bucketTo?: string;
  onClose: () => void;
  dimensionConfig?: { dimensions: string; label?: string };
  drilldownLinkTemplate?: string;
  heatMetrics?: HeatMetricConfig[];
  bucketIndex?: number;
  bucketMs?: number;
  riskZ?: number;
  lookback?: number;
  analysisDays?: number;
  ftrPills?: FtrPillSettings;
}

function FtrPill({ id, settings, children }: { id: FtrPillId; settings?: FtrPillSettings; children: React.ReactNode }) {
  const { hidden } = resolveFtrPills(settings);
  if (hidden.includes(id) || !children) return null;
  return <>{children}</>;
}

const SECTION_MIN_WIDTHS: Record<string, number> = { Triage: 172, Investigate: 258, Predict: 116, Act: 156 };

function FtrPillGroup({ settings, children }: { settings?: FtrPillSettings; children: React.ReactNode }) {
  const { hidden } = resolveFtrPills(settings);
  const allPills = React.Children.toArray(children).filter(
    (child): child is React.ReactElement<{ id: FtrPillId }> =>
      React.isValidElement(child) && typeof (child as React.ReactElement<{ id?: unknown }>).props.id === "string"
  );
  const pillMap = new Map(allPills.map(p => [p.props.id, p]));

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flexShrink: 0 }}>
      {FTR_PILL_SECTIONS.map(section => {
        const visible = section.ids.filter(id => pillMap.has(id) && !hidden.includes(id));
        if (!visible.length) return null;
        return (
          <div key={section.label} style={{ display: "flex", gap: 4, minWidth: SECTION_MIN_WIDTHS[section.label] ?? 100 }}>
            {visible.map(id => pillMap.get(id)!)}
          </div>
        );
      })}
    </div>
  );
}

function FtrPillGroupHeader({ settings }: { settings?: FtrPillSettings }) {
  const { hidden } = resolveFtrPills(settings);
  const visibleSections = FTR_PILL_SECTIONS.filter(s => s.ids.some(id => !hidden.includes(id)));
  if (!visibleSections.length) return null;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "4px 16px 5px", borderBottom: "1px solid rgba(255,255,255,0.08)", flexShrink: 0 }}>
      <div style={{ flex: 1 }} />
      {visibleSections.map(section => (
        <div key={section.label} style={{ minWidth: SECTION_MIN_WIDTHS[section.label] ?? 100, fontSize: 9, fontWeight: 700, letterSpacing: "0.09em", textTransform: "uppercase" as const, color: "rgba(255,255,255,0.32)" }}>
          {section.label}
        </div>
      ))}
    </div>
  );
}

export async function resolveDeepDiveTarget(candidate: DeepDiveCandidate, from: string, to: string, historyEnd: number, bucketMs: number, execute: DetailQuery = executeDetailQuery): Promise<DeepDiveTarget | undefined> {
  const metric = candidate.metric;
  const custom = metric.type === "dql" || Boolean(metric.dqlQuery?.trim());
  const cfg = detectEntityConfig(metric.metricKey, metric.label, metric.dimensionConfig?.dimensions);
  let targets: DeepDiveTarget[];
  if (custom) {
    if (!metric.drilldownHistoryQuery?.trim() || !metric.dimensionConfig?.dimensions) return undefined;
    const query = buildDqlDrilldownQuery(metric, from, to, `${bucketMs / 60000}m`);
    if (!query) return undefined;
    const rows = parseDqlDrilldownRecords(await execute(query.replace(/\|\s*limit\s+\d+/gi, "")));
    if (!rows) throw new Error("Entity breakdown returned invalid rows.");
    targets = rows.map(row => ({ label: row.displayName, row: row.displayName, dimensions: metric.dimensionConfig?.dimensions }));
  } else {
    if (!cfg) return undefined;
    const key = metric.type === "ratio" && metric.metricKey === "dt.service.request.failure_count" && metric.denominatorKey === "dt.service.request.count"
      ? "dt.service.request.failure_rate" : metric.metricKey;
    const dimensions = followTheRedDimensions(metric.dimensionConfig?.dimensions, cfg.queryType === "frontend" ? ["frontend.name", "page.name"] : [cfg.entityField]);
    const groups = await Promise.all(dimensions.map(async dimension => {
      const query = buildExploreQuery(key, metric.label, cfg, from, to, dimension, metric);
      const records = await execute(query.replace(/\|\s*limit\s+\d+/gi, ""));
      return records.flatMap(record => {
        const label = typeof record.displayName === "string" ? record.displayName : "";
        const value = typeof record.dimensionValue === "string" ? record.dimensionValue : "";
        const id = typeof record.entityId === "string" ? record.entityId : "";
        return label && value ? [{ label: `${dimension}: ${label}`, entityId: id || undefined, entityField: cfg.entityField, dimensionField: dimension, dimensionValue: value, dimensionSource: cfg.entityField }] : [];
      });
    }));
    targets = groups.flat();
  }
  if (!targets.length) return undefined;
  const bucketStart = Date.parse(from.replace(/^"|"$/g, ""));
  const currentIndex = Math.floor((bucketStart - (historyEnd - 30 * 86400000)) / bucketMs);
  let next = 0;
  const ranked: { target: DeepDiveTarget; score: number }[] = [];
  async function worker() {
    while (next < targets.length) {
      const target = targets[next++];
      const history = await fetchDeepDiveSeries([metric], target, historyEnd, bucketMs, 30, execute);
      if (history.errors.length) throw new Error(`Entity ranking failed: ${history.errors.join(" ")}`);
      const series = history.series[0];
      if (!series || (!series.scope.startsWith("Entity:") && !series.scope.startsWith("Dimension:") && !series.scope.startsWith("Configured row:"))) continue;
      const score = deepDiveScoreAt(series, currentIndex);
      if (score !== null) ranked.push({ target, score });
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, targets.length) }, () => worker()));
  ranked.sort((a, b) => b.score - a.score);
  return ranked[0]?.target;
}

function FtrLinkButton({ template, row }: { template: string; row: string }) {
  const link = resolveFtrLink(template, row, getEnvironmentUrl());
  if (!link) return null;
  if ("error" in link) return <span role="alert" style={{ fontSize: 11, color: "#F87171" }}>FTR link: {link.error}</span>;
  return <button
    onClick={(event) => { event.stopPropagation(); window.open(link.url, "_blank", "noopener,noreferrer"); }}
    title={`Open ${row} in the configured app`}
    style={{ background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 5, color: "#7ab4ff", fontSize: 10, padding: "2px 7px", cursor: "pointer", whiteSpace: "nowrap" }}
  >Open in Dynatrace</button>;
}

function ExploreAppLinkButton({ path, from, to }: { path: string; from: string; to: string }) {
  const link = resolveExploreAppLink(path, getEnvironmentUrl());
  if (!link) return null;
  if ("error" in link) return <span role="alert" style={{ fontSize: 11, color: "#F87171" }}>Explore App Path: {link.error}</span>;
  return <button
    type="button"
    onClick={event => {
      event.stopPropagation();
      window.open(appendTfToUrl(link.url, buildTfParam(from, to)), "_blank", "noopener,noreferrer");
    }}
    title="Open the configured Dynatrace app with this timeframe; the selected dimension is not preselected"
    style={{ background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 5, color: "#7ab4ff", fontSize: 10, padding: "2px 7px", cursor: "pointer", whiteSpace: "nowrap" }}
  >Open in Dynatrace</button>;
}

type FtrRangeScope = "bucket" | "timeframe";

function FtrTimeRangeToggle({ value, onChange }: { value: FtrRangeScope; onChange: (scope: FtrRangeScope) => void }) {
  const buttonStyle = (scope: FtrRangeScope): React.CSSProperties => ({
    background: value === scope ? "rgba(69,137,255,0.2)" : "transparent",
    border: `1px solid ${value === scope ? "rgba(69,137,255,0.55)" : "rgba(255,255,255,0.12)"}`,
    borderRadius: 5,
    color: value === scope ? "#a9ceff" : "rgba(255,255,255,0.55)",
    fontSize: 11,
    fontWeight: value === scope ? 700 : 500,
    padding: "4px 9px",
    cursor: "pointer",
  });
  return (
    <div role="group" aria-label="FTR time range" style={{ display: "flex", alignItems: "center", gap: 4 }}>
      <span style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginRight: 2 }}>Range</span>
      <button type="button" aria-label="Show selected bucket" aria-pressed={value === "bucket"} style={buttonStyle("bucket")} onClick={() => onChange("bucket")}>Bucket</button>
      <button type="button" aria-label="Show selected timeframe" aria-pressed={value === "timeframe"} style={buttonStyle("timeframe")} onClick={() => onChange("timeframe")}>Timeframe</button>
    </div>
  );
}

function ftrRange(scope: FtrRangeScope, from: string, to: string, bucketFrom?: string, bucketTo?: string): { from: string; to: string } {
  return scope === "bucket" && bucketFrom && bucketTo
    ? { from: bucketFrom, to: bucketTo }
    : { from, to };
}

function useFixedFtrTimeframe(from: string, to: string): { from: string; to: string } {
  return useMemo(() => {
    const now = Date.now();
    return {
      from: JSON.stringify(new Date(resolveDqlTimeframeEnd(from, now)).toISOString()),
      to: JSON.stringify(new Date(resolveDqlTimeframeEnd(to, now)).toISOString()),
    };
  }, [from, to]);
}

export function ConversionExploreModal({ metric, personaLabel, from, to, bucketFrom, bucketTo, interval, onClose, heatMetrics = [metric], bucketIndex = 0, bucketMs = 300000, riskZ = 1.5, lookback = 3, analysisDays, ftrPills }: { metric: HeatMetricConfig; personaLabel?: string; from: string; to: string; bucketFrom?: string; bucketTo?: string; interval: string; onClose: () => void; heatMetrics?: HeatMetricConfig[]; bucketIndex?: number; bucketMs?: number; riskZ?: number; lookback?: number; analysisDays?: number; ftrPills?: FtrPillSettings }) {
  const [dimensions, setDimensions] = useState(metric.dimensionConfig?.dimensions ?? "");
  const [query, setQuery] = useState("");
  const [queryError, setQueryError] = useState("");
  const [analysisMetric, setAnalysisMetric] = useState<HeatMetricConfig | null>(null);
  const canToggleRange = Boolean(bucketFrom && bucketTo);
  const [timeScope, setTimeScope] = useState<FtrRangeScope>(canToggleRange ? "bucket" : "timeframe");
  const timeframe = useFixedFtrTimeframe(from, to);
  const activeRange = ftrRange(timeScope, timeframe.from, timeframe.to, bucketFrom, bucketTo);
  const run = () => {
    try {
      const next = buildConversionDrilldownQuery(metric, dimensions, activeRange.from, activeRange.to, interval);
      if (!next) throw new Error("This metric requires a configured drill-down DQL query.");
      const generated = buildConversionAnalysisQueries(metric, dimensions);
      const configuredMetric: HeatMetricConfig = {
        ...metric,
        displayUnit: metric.displayUnit ?? (metric.displaySuffix?.trim() === "%" || generated ? "pct" : undefined),
        dimensionConfig: { ...metric.dimensionConfig, dimensions },
        drilldownHistoryQuery: metric.drilldownHistoryQuery?.trim() || generated?.historyQuery,
        drilldownDimensionQuery: metric.drilldownDimensionQuery?.trim() || generated?.dimensionQuery,
      };
      setQueryError("");
      setAnalysisMetric(configuredMetric);
      setQuery(next);
    } catch (error) {
      setQuery("");
      setAnalysisMetric(null);
      setQueryError(error instanceof Error ? error.message : String(error));
    }
  };
  if (query && analysisMetric) {
    const analysisMetrics = [...heatMetrics.filter(item => item.label !== analysisMetric.label), analysisMetric];
    return <DqlExploreModal query={query} metric={analysisMetric} personaLabel={personaLabel} from={timeframe.from} to={timeframe.to} bucketFrom={bucketFrom} bucketTo={bucketTo} initialTimeScope={timeScope} conversionDimensions={dimensions} interval={interval} onClose={onClose} heatMetrics={analysisMetrics} bucketIndex={bucketIndex} bucketMs={bucketMs} riskZ={riskZ} lookback={lookback} analysisDays={analysisDays} ftrPills={ftrPills} sortWorstFirst />;
  }
  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.55)" }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <PopupWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 12, width: 750, maxWidth: "94vw", maxHeight: "75vh", overflowY: "auto", padding: 18 }}>
        <div data-popup-drag-handle style={{ display: "flex", justifyContent: "space-between", color: "#E0E6F0", fontWeight: 700 }}>
          <span>Follow the Red — {metric.label}</span><PopupCloseButton onClick={onClose}>×</PopupCloseButton>
        </div>
        <p style={{ color: "rgba(255,255,255,0.65)", fontSize: 12 }}>Enter fields present on the events, such as country or browser. Multiple fields group by their combination. Sessions are counted from events within each group; this is not a sequential funnel.</p>
        {canToggleRange && <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 10 }}>
          <span style={{ color: "rgba(255,255,255,0.45)", fontSize: 11 }}>Analyze the selected hot bucket or the full timeframe.</span>
          <FtrTimeRangeToggle value={timeScope} onChange={setTimeScope} />
        </div>}
        <div style={{ display: "flex", gap: 8 }}>
          <input aria-label="Conversion dimensions" value={dimensions} onChange={event => setDimensions(event.target.value)} placeholder="e.g. geo.country.name, browser.name" style={{ flex: 1, background: "#121620", color: "#fff", border: "1px solid #536078", borderRadius: 4, padding: 8 }} />
          <button onClick={run}>Show breakdown</button>
        </div>
        {queryError && <p role="alert" style={{ color: "#F87171" }}>{queryError}</p>}
      </PopupWindow>
    </div>, document.body);
}

export function DqlExploreModal({ query, metric, personaLabel = "NavigatorIQ", from, to, bucketFrom, bucketTo, initialTimeScope, conversionDimensions, interval, onClose, heatMetrics = [metric], bucketIndex = 0, bucketMs = 300000, riskZ = 1.5, lookback = 3, analysisDays, sortWorstFirst = false, ftrPills }: { query: string; metric: HeatMetricConfig; personaLabel?: string; from: string; to: string; bucketFrom?: string; bucketTo?: string; initialTimeScope?: FtrRangeScope; conversionDimensions?: string; interval?: string; onClose: () => void; heatMetrics?: HeatMetricConfig[]; bucketIndex?: number; bucketMs?: number; riskZ?: number; lookback?: number; analysisDays?: number; sortWorstFirst?: boolean; ftrPills?: FtrPillSettings }) {
  const canToggleRange = Boolean(bucketFrom && bucketTo);
  const [timeScope, setTimeScope] = useState<FtrRangeScope>(initialTimeScope ?? (canToggleRange ? "bucket" : "timeframe"));
  const timeframe = useFixedFtrTimeframe(from, to);
  const activeRange = ftrRange(timeScope, timeframe.from, timeframe.to, bucketFrom, bucketTo);
  const activeInterval = interval ?? `${bucketMs / 60000}m`;
  const scopedQuery = conversionDimensions
    ? buildConversionDrilldownQuery(metric, conversionDimensions, activeRange.from, activeRange.to, activeInterval) ?? query
    : buildDqlDrilldownQuery(metric, activeRange.from, activeRange.to, activeInterval) ?? query;
  const activeBucketIndex = timeScope === "bucket" && canToggleRange ? 0 : bucketIndex;
  const result = useDql<Record<string, unknown>>({ query: scopedQuery });
  const prevWindow = previousRange(activeRange.from, activeRange.to);
  const prevScopedQuery = prevWindow
    ? (conversionDimensions
      ? buildConversionDrilldownQuery(metric, conversionDimensions, prevWindow.from, prevWindow.to, activeInterval) ?? ""
      : buildDqlDrilldownQuery(metric, prevWindow.from, prevWindow.to, activeInterval) ?? "")
    : "";
  const prevResult = useDql<Record<string, unknown>>({ query: prevScopedQuery });
  const [activeDrill, setActiveDrill] = useState<{ type: MobileSessionDrill; frontend: string; label: string; entityId?: string; errorType?: string | null; conversionCounts?: { converted: number; sessions: number } } | null>(null);
  const [deepDiveTarget, setDeepDiveTarget] = useState<DeepDiveTarget | null>(null);
  const [simulation, setSimulation] = useState<SimulationContext | null>(null);
  const [skill, setSkill] = useState<FtrSkillContext | null>(null);
  const [sortMode, setSortMode] = useState<"biggest-change" | "worst-value">(sortWorstFirst ? "worst-value" : "biggest-change");
  const records = result.data?.records;
  const parsedRows = useMemo(() => records ? parseDqlDrilldownRecords(records) : undefined, [records]);
  const execute = useDetailQuery();
  const [sessionCounts, setSessionCounts] = useState<{ query: string; counts?: Map<string, number>; error?: string } | null>(null);
  const errorRatePersona = (["digital", "mobile"] as const).find(persona => {
    const builtIn = DEFAULT_HEAT_METRICS[persona].find(item => item.label === "Errors per Active Session-Minute");
    return !!builtIn && metric.label === builtIn.label && metric.dqlQuery === builtIn.dqlQuery && metric.drilldownQuery === builtIn.drilldownQuery;
  });
  const isMobileDqlMetric = !errorRatePersona && metric.type === "dql" &&
    ((metric.drilldownQuery?.includes("user.sessions") ?? false) || isMobileTimeseriesMetricQuery(metric.dqlQuery));
  const sessionQuery = (errorRatePersona || isMobileDqlMetric) && parsedRows?.length
    ? buildErrorRateSessionCountQuery(parsedRows.map(row => row.displayName), activeRange.from, activeRange.to, isMobileDqlMetric || errorRatePersona === "mobile")
    : "";
  useEffect(() => {
    if (!sessionQuery) return;
    let active = true;
    setSessionCounts({ query: sessionQuery });
    execute(sessionQuery, true).then(records => {
      if (active) setSessionCounts({ query: sessionQuery, counts: parseErrorRateSessionCounts(records) });
    }).catch(error => {
      if (active) setSessionCounts({ query: sessionQuery, error: error instanceof Error ? error.message : String(error) });
    });
    return () => { active = false; };
  }, [execute, sessionQuery]);
  const currentSessionCounts = sessionCounts?.query === sessionQuery ? sessionCounts : null;
  const higherIsBetterForSort = typeof metric.warningThreshold === "number" && typeof metric.criticalThreshold === "number" && metric.warningThreshold !== metric.criticalThreshold
    ? metric.warningThreshold > metric.criticalThreshold
    : isHigherBetter(metric.metricKey, metric.label);
  const prevMap = useMemo(() => {
    if (!prevResult.isSuccess || !prevResult.data?.records) return null;
    const prevRows = parseDqlDrilldownRecords(prevResult.data.records);
    if (!prevRows) return null;
    return new Map(prevRows.map(r => [r.displayName, r.value]));
  }, [prevResult.isSuccess, prevResult.data?.records]);
  const rows = useMemo(() => {
    if (!parsedRows) return parsedRows;
    const withPrev = parsedRows.map(row => ({ ...row, prevValue: prevMap?.get(row.displayName) }));
    if (sortMode === "worst-value") {
      return [...withPrev].sort((a, b) => (higherIsBetterForSort ? a.value - b.value : b.value - a.value) || a.displayName.localeCompare(b.displayName));
    }
    return [...withPrev].sort((a, b) => {
      const score = (r: typeof withPrev[0]) => {
        if (!r.prevValue || r.prevValue <= 0) return 0;
        const pct = (r.value - r.prevValue) / r.prevValue;
        return higherIsBetterForSort ? -pct : pct;
      };
      return score(b) - score(a);
    });
  }, [parsedRows, prevMap, sortMode, higherIsBetterForSort]);
  const mobileSession = isMobileSessionDrilldown(metric);
  const errorFrontend = getMobileErrorDrilldownFrontend(metric);
  const mobile = mobileSession || !!errorFrontend;
  const linkTemplate = metric.drilldownLinkTemplate?.trim();
  const drills: { type: MobileSessionDrill; label: string; color: string; rgb: string; opacity: string }[] = [
    { type: "forecast", label: "Forecast", color: "#a5b4fc", rgb: "99,102,241", opacity: "0.12" },
    { type: "diagnose", label: "Diagnose", color: "#6ee7b7", rgb: "16,185,129", opacity: "0.1" },
    { type: "baseline", label: "Baseline", color: "#FFC800", rgb: "255,200,0", opacity: "0.08" },
    { type: "heatmap", label: "Heatmap", color: "#FF3D9A", rgb: "255,61,154", opacity: "0.08" },
    { type: "dimension", label: "Dimension", color: "#23A5D0", rgb: "35,165,208", opacity: "0.08" },
    { type: "impact", label: "Impact", color: "#a78bfa", rgb: "139,92,246", opacity: "0.08" },
    { type: "anomaly", label: "Anomaly", color: "#f87171", rgb: "239,68,68", opacity: "0.08" },
  ];
  const fmt = makeDqlMetricFmt(metric);
  const higherIsBetter = isHigherBetter(metric.metricKey, metric.label);
  const formatValue = fmt;

  return <>
    {createPortal(
    <div
      style={{ position: "fixed", inset: 0, zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.55)" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <PopupWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 12, width: 1300, maxWidth: "94vw", maxHeight: "72vh", display: "flex", flexDirection: "column", boxShadow: "0 20px 60px rgba(0,0,0,0.7)" }}>
        <div data-popup-drag-handle style={{ padding: "14px 16px 12px", borderBottom: "1px solid rgba(255,255,255,0.07)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: "#E0E6F0" }}>Follow the Red — {metric.label}</div>
            <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>{metric.dimensionConfig?.label || "Dimension breakdown"} · selected {timeScope} · click a chip to drill down</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              onClick={() => setSortMode(m => m === "biggest-change" ? "worst-value" : "biggest-change")}
              title={sortMode === "biggest-change" ? "Sorted by biggest % change from prior period — click to sort by worst absolute value" : "Sorted by worst absolute value — click to sort by biggest change"}
              style={{ fontSize: 10, padding: "3px 9px", background: sortMode === "biggest-change" ? "rgba(255,61,154,0.12)" : "rgba(69,137,255,0.1)", border: `1px solid ${sortMode === "biggest-change" ? "rgba(255,61,154,0.4)" : "rgba(69,137,255,0.3)"}`, borderRadius: 5, color: sortMode === "biggest-change" ? "#FF3D9A" : "#7ab4ff", cursor: "pointer", fontWeight: 600, whiteSpace: "nowrap" as const }}
            >{sortMode === "biggest-change" ? "▲ Biggest Change" : "↓ Worst Value"}</button>
            {canToggleRange && <FtrTimeRangeToggle value={timeScope} onChange={setTimeScope} />}
            <PopupCloseButton onClick={onClose} style={{ background: "none", border: "none", color: "rgba(255,255,255,0.4)", fontSize: 18, cursor: "pointer", padding: "0 4px", lineHeight: 1 }}>✕</PopupCloseButton>
          </div>
        </div>
        <div style={{ overflowY: "auto", flex: 1, padding: "8px 0" }}>
          {result.isLoading && <LoadingSpinner message={`Querying ${metric.dimensionConfig?.label?.replace(/^by /i, "") ?? "dimension breakdown"}…`} size="sm" padding={16} />}
          {result.isError && <div role="alert" style={{ padding: "20px 16px", color: "#F87171", fontSize: 12 }}>Query failed: {result.error.message}</div>}
          {result.isSuccess && rows === null && <div role="alert" style={{ padding: "20px 16px", color: "#F87171", fontSize: 12 }}>Drill-down query must return a text displayName and numeric value for each row.</div>}
          {result.isSuccess && rows?.length === 0 && <div style={{ padding: "20px 16px", color: "rgba(255,255,255,0.4)", fontSize: 13 }}>No data returned for this metric in the selected timeframe.</div>}
          {currentSessionCounts?.error && <div role="alert" style={{ padding: "4px 16px", color: "#F87171", fontSize: 12 }}>Session counts unavailable: {currentSessionCounts.error}</div>}
          {result.isSuccess && (rows?.length ?? 0) > 0 && <FtrPillGroupHeader settings={ftrPills} />}
          {result.isSuccess && rows?.map((row, i) => {
            const errorRow = !!errorFrontend && row.frontend === errorFrontend && row.errorType !== undefined;
            const hostId = isBuiltInRowQuery(metric, "network") && /^HOST-[0-9A-Fa-f]{16}$/.test(row.entityId ?? "") ? row.entityId : undefined;
            const canDrill = !errorFrontend || errorRow;
            const hasThresholds = typeof metric.warningThreshold === "number" && typeof metric.criticalThreshold === "number"
              && (higherIsBetter ? metric.warningThreshold > metric.criticalThreshold : metric.criticalThreshold > metric.warningThreshold);
            const valueColor = hasThresholds
              ? higherIsBetter
                ? row.value <= metric.criticalThreshold! ? "#FF3D9A" : row.value <= metric.warningThreshold! ? "#FFF04D" : "#10B981"
                : row.value >= metric.criticalThreshold! ? "#FF3D9A" : row.value >= metric.warningThreshold! ? "#FFF04D" : "#10B981"
              : higherIsBetter && /conversion/i.test(metric.label)
                ? row.value >= 80 ? "#10B981" : row.value >= 50 ? "#FFF04D" : "#FF3D9A"
                : i === 0 ? "#FF3D9A" : i < 3 ? "#FFF04D" : "#10B981";
            const conversionCounts = row.numerator !== undefined && row.denominator !== undefined
              ? { converted: row.numerator, sessions: row.denominator }
              : undefined;
            const delta = row.prevValue != null && row.prevValue > 0
              ? (row.value - row.prevValue) / row.prevValue * 100
              : null;
            const showDelta = delta != null && Math.abs(delta) >= 2;
            const worsening = delta != null && (higherIsBetterForSort ? delta < -2 : delta > 2);
            const anomalyPct = delta != null ? (higherIsBetterForSort ? -delta : delta) : null;
            const borderColor = anomalyPct == null ? "rgba(255,255,255,0.05)"
              : anomalyPct > 50 ? "#FF3D9A"
              : anomalyPct > 20 ? "#FFF04D"
              : anomalyPct > 5  ? "rgba(255,131,43,0.7)"
              : "rgba(255,255,255,0.05)";
            const rankColor = i === 0 ? "#FF3D9A" : i < 3 ? "#FFF04D" : "rgba(255,255,255,0.3)";
            const sessionCount = (errorRatePersona || isMobileDqlMetric)
              ? (currentSessionCounts?.counts?.get(row.displayName) ?? null)
              : (row.sessions != null ? row.sessions : null);
            return (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 16px", borderLeft: `3px solid ${borderColor}`, borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
                <div style={{ width: 20, textAlign: "center", fontSize: 11, color: rankColor, fontWeight: i < 3 ? 700 : 400, flexShrink: 0 }}>{i + 1}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "#C9D8F0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.displayName}</div>
                  {sessionCount != null && sessionCount > 0 && (
                    <div style={{ fontSize: 10, color: "rgba(255,255,255,0.22)", marginTop: 1 }}>{formatCount(sessionCount)} sessions</div>
                  )}
                </div>
                {showDelta && (
                  <div style={{ fontSize: sortMode === "biggest-change" ? 11 : 10, padding: sortMode === "biggest-change" ? "3px 6px" : "2px 5px", borderRadius: 4, background: worsening ? "rgba(239,68,68,0.15)" : "rgba(16,185,129,0.15)", color: worsening ? "#F87171" : "#34D399", flexShrink: 0, fontWeight: 600 }}>
                    {worsening ? "▲" : "▼"} {Math.abs(delta!).toFixed(0)}%
                  </div>
                )}
                <span style={{ fontSize: 13, fontWeight: 700, color: valueColor, flexShrink: 0, whiteSpace: "nowrap" }}>{formatValue(row.value)}</span>
                {metric.drilldownHistoryQuery && <DqlFtrSparkline metric={metric} rowName={row.displayName} from={activeRange.from} to={activeRange.to} execute={execute} />}
                <FtrPillGroup settings={ftrPills}>
                  <FtrPill id="open" settings={ftrPills}>{linkTemplate ? <FtrLinkButton template={linkTemplate} row={row.displayName} /> : mobile && canDrill
                    ? <button
                      onClick={() => window.open(appendTfToUrl(`${getEnvironmentUrl()}/ui/apps/${errorRow ? "dynatrace.error.inspector/all" : "dynatrace.experience.vitals"}`, buildTfParam(activeRange.from, activeRange.to)), "_blank", "noopener,noreferrer")}
                      title={`Open ${errorRow ? "Errors" : "Digital Experience"} in Dynatrace (frontend is not preselected)`}
                      style={{ background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 5, color: "#7ab4ff", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                    >Open in Dynatrace</button>
                    : canDrill && metric.exploreAppPath?.trim()
                      ? <ExploreAppLinkButton path={metric.exploreAppPath} from={activeRange.from} to={activeRange.to} />
                      : null}</FtrPill>
                  {canDrill && drills.map(drill => <FtrPill key={drill.type} id={drill.type} settings={ftrPills}><button onClick={() => setActiveDrill({ type: drill.type, frontend: errorRow ? row.frontend! : row.displayName, label: row.displayName, entityId: hostId, errorType: errorRow ? row.errorType : undefined, conversionCounts })}
                    style={{ background: `rgba(${drill.rgb},${drill.opacity})`, border: `1px solid rgba(${drill.rgb},${drill.type === "forecast" || drill.type === "diagnose" ? "0.3" : "0.25"})`, borderRadius: 5, color: drill.color, fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                  >{drill.label}</button></FtrPill>)}
                  {canDrill && <FtrPill id="deepDive" settings={ftrPills}><button onClick={() => setDeepDiveTarget({ label: row.displayName, row: errorRow ? row.frontend : row.displayName, dimensions: metric.dimensionConfig?.dimensions, ...(hostId ? { entityId: hostId, entityField: "dt.smartscape.host" } : {}) })}
                    style={{ background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 5, color: "#7ab4ff", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}>Deep Dive</button></FtrPill>}
                  <FtrPill id="skills" settings={ftrPills}><button onClick={() => setSkill({ persona: personaLabel, metric: metric.label, row: row.displayName, entityId: hostId, dimension: metric.dimensionConfig?.dimensions, ...activeRange })} style={{ background: "rgba(35,165,208,0.12)", border: "1px solid rgba(35,165,208,0.35)", borderRadius: 5, color: "#7dd3fc", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}>Skills</button></FtrPill>
                  <FtrPill id="simulate" settings={ftrPills}><button onClick={() => setSimulation({
                    metric, target: {
                      label: row.displayName, row: errorRow ? row.frontend : row.displayName, dimensions: metric.dimensionConfig?.dimensions,
                      ...(hostId ? { entityId: hostId, entityField: "dt.smartscape.host" } : {}),
                      ...(!hostId && !errorRow && metric.type === "dql" ? { dimensionSource: "dt.smartscape.frontend", dimensionField: "frontend.name", dimensionValue: row.displayName } : {}),
                    },
                    mobileSession: !errorFrontend && usesMobileSessionRows({ metric, row: row.displayName, mobileSession, from: activeRange.from, to: activeRange.to }),
                    errorFrontend: errorRow ? row.frontend : undefined, errorType: errorRow ? row.errorType : undefined,
                  })} style={{ background: "rgba(167,139,250,0.12)", border: "1px solid rgba(167,139,250,0.35)", borderRadius: 5, color: "#c4b5fd", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}>Simulate</button></FtrPill>
                </FtrPillGroup>
              </div>
            );
          })}
          {!!errorFrontend && result.isSuccess && rows?.some(row => row.frontend !== errorFrontend || row.errorType === undefined) && <div role="alert" style={{ fontSize: 11, color: "#F87171", margin: "10px 16px" }}>Drill pills are unavailable for rows without a valid frontend and error type.</div>}
          {isBuiltInRowQuery(metric, "network") && result.isSuccess && rows?.some(row => !/^HOST-[0-9A-Fa-f]{16}$/.test(row.entityId ?? "")) && <div role="alert" style={{ fontSize: 11, color: "#F87171", margin: "10px 16px" }}>Some rows have no valid host ID; host topology and automatic traffic cannot be scoped for those rows.</div>}
        </div>
        <div style={{ padding: "10px 16px", borderTop: "1px solid rgba(255,255,255,0.07)" }}>
          <div style={{ fontSize: 10, color: "rgba(255,255,255,0.22)", marginBottom: 8, lineHeight: 1.5 }}>
            % chips compare <strong style={{ color: "rgba(255,255,255,0.4)" }}>current timeframe vs. previous equal-length timeframe</strong> &nbsp;·&nbsp; <span style={{ color: "#F87171" }}>▲</span> worsened &nbsp;·&nbsp; <span style={{ color: "#34D399" }}>▼</span> improved &nbsp;·&nbsp; no chip = stable (&lt;2%) or no prior data &nbsp;·&nbsp; <span style={{ color: "#FF3D9A" }}>left border</span> = anomaly intensity
          </div>
          {metric.exploreAppPath?.trim() && (
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <ExploreAppLinkButton path={metric.exploreAppPath} from={activeRange.from} to={activeRange.to} />
            </div>
          )}
        </div>
      </PopupWindow>
    </div>,
    document.body
    )}
    {activeDrill?.type === "impact" && <ImpactPanel context={{
      metric, heatMetrics, row: activeDrill.label, value: rows?.find(row => row.displayName === activeDrill.label)?.value,
      from: activeRange.from, to: activeRange.to, conversionCounts: activeDrill.conversionCounts, mobileSession,
      ...(isBuiltInRowQuery(metric, "network") ? { entityId: activeDrill.entityId, entityField: "dt.smartscape.host" } : {}),
      ...(errorRatePersona === "digital" ? { frontendApp: activeDrill.frontend } : {}),
      mobileApp: usesMobileSessionRows({ metric, row: activeDrill.frontend, mobileSession, from: activeRange.from, to: activeRange.to }) ? activeDrill.frontend : undefined,
      errorFrontend: activeDrill.errorType !== undefined ? activeDrill.frontend : undefined,
      errorType: activeDrill.errorType,
    }} onClose={() => setActiveDrill(null)} />}
    {activeDrill && activeDrill.type !== "impact" && (activeDrill.type === "forecast" || activeDrill.type === "heatmap" || activeDrill.type === "dimension"
      ? <DqlSharedPanel key={`${activeDrill.type}:${activeDrill.label}:${activeRange.from}:${activeRange.to}`} type={activeDrill.type} label={activeDrill.label} context={{ metric, row: activeDrill.frontend, mobileSession, errorFrontend, errorType: activeDrill.errorType, from: activeRange.from, to: activeRange.to }} onClose={() => setActiveDrill(null)} />
      : <MobileSessionDrillPanel key={`${activeDrill.type}:${activeDrill.label}`} type={activeDrill.type} personaLabel={personaLabel} frontend={activeDrill.frontend} errorType={activeDrill.errorType} from={activeRange.from} to={activeRange.to} context={{ metric, row: activeDrill.frontend, mobileSession, errorFrontend, errorType: activeDrill.errorType, from: activeRange.from, to: activeRange.to }} onClose={() => setActiveDrill(null)} />)}
    {deepDiveTarget && <DeepDivePanel metrics={heatMetrics} candidates={[{ metric, bucketIndex: activeBucketIndex, score: 0 }]} target={deepDiveTarget} from={activeRange.from} to={activeRange.to} bucketMs={bucketMs} riskZ={riskZ} lookback={lookback} configurableAnalysis onClose={() => setDeepDiveTarget(null)} />}
    {skill && <FtrSkillPanel context={skill} onClose={() => setSkill(null)} />}
    {simulation && <SimulationPanel key={simulation.target.label} context={simulation} onClose={() => setSimulation(null)} />}
  </>;
}

export function ExploreModal({ metricKey, metricLabel, personaLabel = "NavigatorIQ", from, to, bucketFrom, bucketTo, onClose, dimensionConfig, drilldownLinkTemplate, heatMetrics = [], bucketIndex = 0, bucketMs = 300000, riskZ = 1.5, lookback = 3, analysisDays, ftrPills }: ExploreModalProps) {
  const execute = useDetailQuery();
  const [sections, setSections] = useState<{ dimension: string; rows: EntityRow[]; error?: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deepDiveTarget, setDeepDiveTarget] = useState<DeepDiveTarget | null>(null);
  const [simulation, setSimulation] = useState<SimulationContext | null>(null);
  const [skill, setSkill] = useState<FtrSkillContext | null>(null);
  const cfg = detectEntityConfig(metricKey, metricLabel, dimensionConfig?.dimensions);
  const selectedMetric = heatMetrics.find(item => item.label === metricLabel);
  const canToggleRange = Boolean(bucketFrom && bucketTo);
  const [timeScope, setTimeScope] = useState<FtrRangeScope>(canToggleRange ? "bucket" : "timeframe");
  const timeframe = useFixedFtrTimeframe(from, to);
  const activeRange = ftrRange(timeScope, timeframe.from, timeframe.to, bucketFrom, bucketTo);
  const activeBucketIndex = timeScope === "bucket" && canToggleRange ? 0 : bucketIndex;

  // ── Chip modals ────────────────────────────────────────────────────────────
  type ChipModal = { type: "forecast" | "diagnose" | "baseline" | "heatmap" | "dimension" | "impact" | "anomaly"; row: EntityRow };
  const [activeChip, setActiveChip] = useState<ChipModal | null>(null);
  const [entitySparkline, setEntitySparkline] = useState<number[] | null>(null);
  const [sparklineLoading, setSparklineLoading] = useState(false);
  const [sparklineError, setSparklineError] = useState<string | null>(null);
  const [historyDays, setHistoryDays] = useState(30);
  const historyRequest = useRef(0);
  const [heatmapPos, setHeatmapPos] = useState({ x: 280, y: 120 });
  const heatmapDragRef = React.useRef<{ startX: number; startY: number; startPosX: number; startPosY: number } | null>(null);

  const higherIsBetter = useMemo(() => isHigherBetter(metricKey, metricLabel), [metricKey, metricLabel]);
  const [sortMode, setSortMode] = useState<"biggest-change" | "worst-value">("biggest-change");
  const sortedSections = useMemo(() => {
    if (!sections) return null;
    if (sortMode !== "biggest-change") return sections;
    return sections.map(section => ({
      ...section,
      rows: [...section.rows].sort((a, b) => {
        const score = (r: EntityRow) => {
          if (!r.prevValue || r.prevValue <= 0) return 0;
          const pct = (r.avgValue - r.prevValue) / r.prevValue;
          return higherIsBetter ? -pct : pct;
        };
        return score(b) - score(a);
      }),
    }));
  }, [sections, sortMode, higherIsBetter]);

  function openChip(type: "forecast" | "diagnose" | "baseline" | "heatmap" | "dimension" | "impact" | "anomaly", row: EntityRow) {
    if (!cfg) return;
    setActiveChip({ type, row });
    setHistoryDays(30);
    if (type === "dimension" || type === "heatmap" || type === "impact") return;
    loadEntityHistory(type, row, 30);
  }

  function loadEntityHistory(type: ChipModal["type"], row: EntityRow, days: number) {
    if (!cfg) return;
    const request = ++historyRequest.current;
    setEntitySparkline(null);
    setSparklineError(null);
    setSparklineLoading(true);
    fetchRowSparkline(metricKey, metricLabel, cfg, row, days, type === "forecast" ? 15 : 60, selectedMetric, execute, type === "forecast" ? undefined : activeRange.to)
      .then((data) => {
        if (request !== historyRequest.current) return;
        const valid = data.filter(Number.isFinite);
        if (valid.length) setEntitySparkline(valid);
        else setSparklineError("No history is available for this dimension.");
      })
      .catch((e) => { if (request === historyRequest.current) setSparklineError(String(e)); })
      .finally(() => { if (request === historyRequest.current) setSparklineLoading(false); });
  }

  function makeGetRequeryData(row: EntityRow) {
    return async (analyzeDays: number, datapointMinutes: number): Promise<number[]> => {
      if (!cfg) return [];
      return fetchRowSparkline(metricKey, metricLabel, cfg, row, analyzeDays, datapointMinutes, selectedMetric, execute);
    };
  }

  function makeGetHeatmapData(row: EntityRow, exec = execute) {
    return async (days: number): Promise<{ values: number[]; bucketMs: number; unit?: string; startMs?: number }> => {
      if (!cfg) return { values: [], bucketMs: 3600000 };
      const endMs = Math.floor(resolveDqlTimeframeEnd(activeRange.to) / 3600000) * 3600000;
      const values = await fetchRowSparkline(metricKey, metricLabel, cfg, row, days, 60, selectedMetric, exec, activeRange.to);
      const unit = cfg.valueUnit;
      return { values, bucketMs: 3600000, unit, startMs: endMs - days * 86400000 };
    };
  }

  function makeDimensionFetchers(row: EntityRow, selectedRange?: { from: string; to: string }) {
    if (!cfg) throw new Error("Metric dimensions are unavailable.");
    const firstField = selectedMetric?.drilldownDimensionFirstField?.trim() || (cfg.queryType === "frontend" ? FRONTEND_CHART_DIMENSIONS.firstField : "");
    const secondField = selectedMetric?.drilldownDimensionSecondField?.trim() || (cfg.queryType === "frontend" ? FRONTEND_CHART_DIMENSIONS.secondField : "");
    const frontend = cfg.queryType === "frontend";
    const fallbackMetric: HeatMetricConfig = metricKey === "dt.service.request.failure_rate"
      ? { label: metricLabel, metricKey: "dt.service.request.failure_count", denominatorKey: "dt.service.request.count", aggregation: "sum", type: "ratio" }
      : { label: metricLabel, metricKey, aggregation: ["dt.service.request.count", "dt.service.request.failure_count"].includes(metricKey) ? "sum" : "avg" };
    const metric = selectedMetric ?? fallbackMetric;
    const additive = metric.type !== "ratio" && metric.aggregation === "sum";
    if (!frontend) {
      const fetch = async (field: string, days: number): Promise<DimSlice[]> => {
        if (!field) throw new Error("Configure both Dimension popup chart fields in metric settings.");
        const range = selectedRange ?? analysisWindow(activeRange.to, days);
        const query = buildMetricDimensionQuery(metric, row.dimensionField, row.dimensionValue, field, range.from, range.to, metricScale(metric, cfg));
        return parseMetricDimensionRecords(await execute(query, true), additive);
      };
      return { fetchGeo: (_: string, days: number) => fetch(firstField, days), fetchBrowser: (_: string, days: number) => fetch(secondField, days), firstField, secondField, additive };
    }
    const lbl = metricLabel.toUpperCase();
    const vitalMap: Array<[RegExp, string, number]> = [
      [/\bLCP\b|LARGEST.CONTENTFUL/, "web_vitals.largest_contentful_paint", 1e6],
      [/\bFCP\b|FIRST.CONTENTFUL/, "web_vitals.first_contentful_paint", 1e6],
      [/\bCLS\b|CUMULATIVE.LAYOUT/, "web_vitals.cumulative_layout_shift", 1],
      [/\bINP\b|INTERACTION.TO.NEXT/, "web_vitals.interaction_to_next_paint", 1e6],
      [/\bTTFB\b|TIME.TO.FIRST.BYTE/, "web_vitals.time_to_first_byte", 1e6],
    ];
    const vitalEntry = vitalMap.find(([pat]) => pat.test(lbl));
    const vitalField = vitalEntry ? vitalEntry[1] : null;
    const vitalDivisor = vitalEntry ? vitalEntry[2] : 1e6;
    const isErrorRate = metricKey === "dt.rum.error.count" || (lbl.includes("ERROR") && lbl.includes("RATE"));
    const isDuration = !vitalField && !isErrorRate && (lbl.includes("DURATION") || lbl.includes("LOAD"));
    const unit: string | undefined = vitalField === "web_vitals.cumulative_layout_shift" ? "" : vitalField ? "s" : isDuration ? "ms" : isErrorRate ? "%" : undefined;
    const vitalFilter = vitalField ? `| filter isNotNull(${vitalField}) and toDouble(${vitalField}) > 0` : isDuration ? `| filter isNotNull(web_vitals.largest_contentful_paint) and isFalseOrNull(characteristics.has_page_summary)` : "";
    const buildExpr = (pct: string, field: string, divisor: number, useLong = false) => {
      const p = parseInt(pct.replace(/\D/g, ""), 10);
      const conv = useLong ? "toLong" : "toDouble";
      const aggFn = isNaN(p) ? `avg(${conv}(${field}))` : `percentile(${conv}(${field}), ${p})`;
      return divisor !== 1 ? `${aggFn} / ${divisor}` : aggFn;
    };
    const fetch = async (pct: string, field: string, limit: number, days: number): Promise<DimSlice[]> => {
        const range = selectedRange ?? analysisWindow(activeRange.to, days);
        const baseFilter = `fetch user.events, from:${range.from}, to:${range.to}${metric.appScope ? `\n| filter frontend.name == ${JSON.stringify(metric.appScope)}` : ""}\n| filterOut dt.rum.user_type == "synthetic" OR isNull(dt.rum.user_type)\n| filter isNotNull(${row.dimensionField}) and toString(${frontendDimensionExpression(row.dimensionField)}) == ${JSON.stringify(row.dimensionValue)}`;
        const expression = frontendDimensionExpression(field);
        const metricExpr = vitalField ? `, avgVal = ${buildExpr(pct, vitalField, vitalDivisor)}` : isDuration ? `, avgVal = ${buildExpr(pct, "duration", 10000000, true)}` : "";
        let q: string;
        if (isErrorRate) {
          q = `${baseFilter}\n| filter isNotNull(${field})\n| summarize count = count(), errors = countIf(characteristics.has_error == true), by: {name = toString(${expression})}\n| fieldsAdd avgVal = if(count > 0, toDouble(errors) / toDouble(count) * 100.0, else: 0.0)\n| sort count desc\n| limit ${limit}`;
        } else {
          q = `${baseFilter}\n| filter isNotNull(${field})\n${vitalFilter ? vitalFilter + "\n" : ""}| summarize count = count()${metricExpr}, by: {name = toString(${expression})}\n| sort count desc\n| limit ${limit}`;
        }
        const recs = await execute(q);
        return parseFrontendDimensionRecords(recs, unit);
    };
    return { fetchGeo: (pct: string, days: number) => fetch(pct, firstField, 8, days), fetchBrowser: (pct: string, days: number) => fetch(pct, secondField, 6, days), firstField, secondField, additive: true };
  }

  const onHeatmapDragStart = (e: React.MouseEvent<HTMLDivElement>) => {
    heatmapDragRef.current = { startX: e.clientX, startY: e.clientY, startPosX: heatmapPos.x, startPosY: heatmapPos.y };
    const onMove = (ev: MouseEvent) => {
      if (!heatmapDragRef.current) return;
      setHeatmapPos({ x: heatmapDragRef.current.startPosX + ev.clientX - heatmapDragRef.current.startX, y: heatmapDragRef.current.startPosY + ev.clientY - heatmapDragRef.current.startY });
    };
    const onUp = () => { heatmapDragRef.current = null; window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  useEffect(() => {
    if (!cfg) return;
    setSections(null);
    setError(null);

    let active = true;
    async function loadRows(config: EntityConfig) {
        const dimensions = followTheRedDimensions(dimensionConfig?.dimensions, config.queryType === "frontend" ? ["frontend.name", "page.name"] : [config.entityField]);
        const loaded = await Promise.all(dimensions.map(async dimension => {
          try {
            const currQ = buildExploreQuery(metricKey, metricLabel, config, activeRange.from, activeRange.to, dimension, selectedMetric);
            const previousWindow = previousRange(activeRange.from, activeRange.to);
            const prevQ = previousWindow ? buildExploreQuery(metricKey, metricLabel, config, previousWindow.from, previousWindow.to, dimension, selectedMetric) : null;
            const [currRecords, prevRecords] = await Promise.all([
              execute(currQ),
              prevQ ? execute(prevQ) : Promise.resolve([]),
            ]);
            const parse = (rec: Record<string, unknown>): EntityRow => {
              const rawValue = rec.avg ?? rec.avgValue;
              const value = Number(rawValue);
              if (typeof rec.displayName !== "string" || typeof rec.dimensionValue !== "string" || rawValue == null || !Number.isFinite(value))
                throw new Error("Dimension breakdown returned an invalid row.");
              return {
                entityId: typeof rec.entityId === "string" ? rec.entityId : "",
                entityName: typeof rec.entityName === "string" ? rec.entityName : undefined,
                displayName: rec.displayName, dimensionField: dimension, dimensionValue: rec.dimensionValue,
                avgValue: value,
                sessions: rec.sessions != null ? Number(rec.sessions) : undefined,
                requestCount: rec.requests != null ? Number(rec.requests) : undefined,
              };
            };
            const previous = new Map(prevRecords.map(parse).map(row => [row.dimensionValue, row.avgValue]));
            const rows = currRecords.map(parse).map(row => ({ ...row, prevValue: previous.get(row.dimensionValue) }));
            return { dimension, rows };
          } catch (e: unknown) {
            return { dimension, rows: [], error: e instanceof Error ? e.message : String(e) };
          }
        }));
        if (active) setSections(loaded);
    }
    loadRows(cfg).catch((e: unknown) => { if (active) setError(formatQueryError(e)); });
    return () => { active = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metricKey, metricLabel, activeRange.from, activeRange.to, dimensionConfig?.dimensions, selectedMetric?.aggregation, selectedMetric?.type, selectedMetric?.denominatorKey, selectedMetric?.displayUnit, selectedMetric?.appScope, execute]);

  let envUrl = "";
  try { envUrl = getEnvironmentUrl(); } catch { /* noop */ }

  const modal = (
    <div
      style={{ position: "fixed", inset: 0, zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.55)" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <PopupWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 12, width: 1300, maxWidth: "94vw", maxHeight: "72vh", display: "flex", flexDirection: "column", boxShadow: "0 20px 60px rgba(0,0,0,0.7)" }}>
        {/* Header */}
        <div data-popup-drag-handle style={{ padding: "14px 16px 12px", borderBottom: "1px solid rgba(255,255,255,0.07)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: "#E0E6F0" }}>Follow the Red — {metricLabel}</div>
            {cfg && <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>Top impacted {cfg.appLabel.toLowerCase()} · selected {timeScope} · click a chip to drill down</div>}
            {!cfg && <div style={{ fontSize: 11, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>Custom DQL metric · selected {timeScope} · no entity drill-down available</div>}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              onClick={() => setSortMode(m => m === "biggest-change" ? "worst-value" : "biggest-change")}
              title={sortMode === "biggest-change" ? "Sorted by biggest % change from prior period — click to sort by worst absolute value" : "Sorted by worst absolute value — click to sort by biggest change"}
              style={{ fontSize: 10, padding: "3px 9px", background: sortMode === "biggest-change" ? "rgba(255,61,154,0.12)" : "rgba(69,137,255,0.1)", border: `1px solid ${sortMode === "biggest-change" ? "rgba(255,61,154,0.4)" : "rgba(69,137,255,0.3)"}`, borderRadius: 5, color: sortMode === "biggest-change" ? "#FF3D9A" : "#7ab4ff", cursor: "pointer", fontWeight: 600, whiteSpace: "nowrap" as const }}
            >{sortMode === "biggest-change" ? "▲ Biggest Change" : "↓ Worst Value"}</button>
            {canToggleRange && <FtrTimeRangeToggle value={timeScope} onChange={setTimeScope} />}
            <button onClick={() => {
              const unit = cfg?.valueUnit ?? "";
              let html = `<h1>Follow the Red \u2014 ${htmlEsc(metricLabel)}</h1>`;
              html += `<p class="meta">Persona: ${htmlEsc(personaLabel)} &nbsp;|&nbsp; Timeframe: ${htmlEsc(timeScope)} &nbsp;|&nbsp; Generated: ${new Date().toLocaleString()}</p>`;
              if (sortedSections && sortedSections.length > 0) {
                sortedSections.forEach(section => {
                  html += `<h2>By ${htmlEsc(section.dimension)}</h2>`;
                  if (section.error) { html += `<p style="color:#c0392b">Query failed: ${htmlEsc(section.error)}</p>`; return; }
                  if (!section.rows.length) { html += `<p>No data returned.</p>`; return; }
                  html += `<table><tr><th>#</th><th>Entity</th><th>Value</th><th>Prior</th><th>Change</th></tr>`;
                  section.rows.forEach((row, i) => {
                    const prior = row.prevValue != null ? row.prevValue : null;
                    const delta = prior != null && prior > 0 ? (row.avgValue - prior) / prior * 100 : null;
                    const deltaStr = delta != null ? `<span class="${delta > 0 ? "pos" : "neg"}">${delta > 0 ? "+" : ""}${delta.toFixed(1)}%</span>` : "\u2014";
                    html += `<tr><td>${i + 1}</td><td>${htmlEsc(row.displayName || row.dimensionValue)}</td><td>${row.avgValue.toFixed(2)}${htmlEsc(unit)}</td><td>${prior != null ? prior.toFixed(2) + htmlEsc(unit) : "\u2014"}</td><td>${deltaStr}</td></tr>`;
                  });
                  html += `</table>`;
                });
              } else {
                html += `<p>No data loaded yet.</p>`;
              }
              printPanel(`Follow the Red \u2014 ${metricLabel}`, html);
            }} style={{ background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.35)", borderRadius: 5, color: "#7ab4ff", fontSize: 11, fontWeight: 600, padding: "3px 9px", cursor: "pointer", whiteSpace: "nowrap" as const }}>📄 PDF</button>
            <PopupCloseButton onClick={onClose} style={{ background: "none", border: "none", color: "rgba(255,255,255,0.4)", fontSize: 18, cursor: "pointer", padding: "0 4px", lineHeight: 1 }}>✕</PopupCloseButton>
          </div>
        </div>

        {/* Body */}
        <div style={{ overflowY: "auto", flex: 1, padding: "8px 0" }}>
          {cfg && sections === null && !error && (
            <div style={{ padding: "24px 16px", color: "rgba(255,255,255,0.4)", fontSize: 13, textAlign: "center" }}>
              Querying {cfg.appLabel.toLowerCase()}…
            </div>
          )}
          {cfg && error && (
            <div style={{ padding: "20px 16px", color: "#F87171", fontSize: 12 }}>Query failed: {error}</div>
          )}
          {cfg && sortedSections?.map(section => <section key={section.dimension} aria-label={`Dimension ${section.dimension}`}>
            <div style={{ padding: "10px 16px 4px", fontSize: 12, fontWeight: 700, color: "#AFC7F2" }}>By {section.dimension}</div>
            {section.error && <div role="alert" style={{ padding: "8px 16px", color: "#F87171", fontSize: 12 }}>Query failed: {section.error}</div>}
            {!section.error && section.rows.length === 0 && <div style={{ padding: "12px 16px", color: "rgba(255,255,255,0.4)", fontSize: 13 }}>No data returned for this dimension in the selected timeframe.</div>}
            {!section.error && section.rows.length > 0 && <FtrPillGroupHeader settings={ftrPills} />}
            {section.rows.map((row, i) => {
            const delta = (row.prevValue != null && row.prevValue > 0)
              ? (row.avgValue - row.prevValue) / row.prevValue * 100
              : null;
            const showDelta = delta != null && Math.abs(delta) >= 2;
            const worsening = delta != null && (higherIsBetter ? delta < -2 : delta > 2);
            const anomalyPct = delta != null ? (higherIsBetter ? -delta : delta) : null;
            const borderColor = anomalyPct == null ? "rgba(255,255,255,0.05)"
              : anomalyPct > 50 ? "#FF3D9A"
              : anomalyPct > 20 ? "#FFF04D"
              : anomalyPct > 5  ? "rgba(255,131,43,0.7)"
              : "rgba(255,255,255,0.05)";
            const rankColor = i === 0 ? "#FF3D9A" : i < 3 ? "#FFF04D" : "rgba(255,255,255,0.3)";
            return (
              <div
                key={row.dimensionValue}
                style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 16px", borderLeft: `3px solid ${borderColor}` }}
              >
                <div style={{ width: 20, textAlign: "center", fontSize: 11, color: rankColor, fontWeight: i < 3 ? 700 : 400, flexShrink: 0 }}>{i + 1}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "#C9D8F0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.displayName}</div>
                  {row.sub && <div style={{ fontSize: 10, color: "rgba(255,255,255,0.35)", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.sub}</div>}
                  {row.sessions != null && row.sessions > 0 && (
                    <div style={{ fontSize: 10, color: "rgba(255,255,255,0.22)", marginTop: 1 }}>{formatCount(row.sessions)} sessions</div>
                  )}
                  {row.requestCount != null && row.requestCount > 0 && (
                    <div style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", marginTop: 1 }}>{formatCount(row.requestCount)} req</div>
                  )}
                </div>
                {showDelta && (
                  <div style={{ fontSize: sortMode === "biggest-change" ? 11 : 10, padding: sortMode === "biggest-change" ? "3px 6px" : "2px 5px", borderRadius: 4, background: worsening ? "rgba(239,68,68,0.15)" : "rgba(16,185,129,0.15)", color: worsening ? "#F87171" : "#34D399", flexShrink: 0, fontWeight: 600 }}>
                    {worsening ? "▲" : "▼"} {Math.abs(delta).toFixed(0)}%
                  </div>
                )}
                <div style={{ fontSize: 13, fontWeight: 700, color: i === 0 ? "#FF3D9A" : i < 3 ? "#FFF04D" : "#10B981", flexShrink: 0 }}>
                  {selectedMetric?.displayUnit && cfg.queryType !== "frontend" ? makeMetricFmt(selectedMetric.displayUnit)(row.avgValue) : formatVal(row.avgValue, cfg.valueUnit)}
                </div>
                <FtrSparkline metricKey={metricKey} metricLabel={metricLabel} cfg={cfg} row={row} metric={selectedMetric} execute={execute} />
                {/* Action chips */}
                <FtrPillGroup settings={ftrPills}>
                  <FtrPill id="open" settings={ftrPills}>{drilldownLinkTemplate?.trim() ? <FtrLinkButton template={drilldownLinkTemplate} row={row.displayName} /> : <button
                    onClick={(e) => { e.stopPropagation(); openEntity(envUrl, row.entityId, cfg, row.dimensionField === "frontend.name" ? row.displayName : undefined, row.appEntityId, row.sub, buildTfParam(activeRange.from, activeRange.to)); }}
                    style={{ background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 5, color: "#7ab4ff", fontSize: 10, padding: "2px 7px", cursor: "pointer", whiteSpace: "nowrap" }}
                    title={row.entityId ? "Open in Dynatrace" : "Open the Dynatrace app (this dimension value cannot be preselected)"}
                  >Open in Dynatrace</button>}</FtrPill>
                  <FtrPill id="forecast" settings={ftrPills}><button
                    onClick={(e) => { e.stopPropagation(); openChip("forecast", row); }}
                    style={{ background: "rgba(99,102,241,0.12)", border: "1px solid rgba(99,102,241,0.3)", borderRadius: 5, color: "#a5b4fc", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                    title="Forecast this metric for this entity"
                  >Forecast</button></FtrPill>
                  <FtrPill id="diagnose" settings={ftrPills}><button
                    onClick={(e) => { e.stopPropagation(); openChip("diagnose", row); }}
                    style={{ background: "rgba(16,185,129,0.1)", border: "1px solid rgba(16,185,129,0.3)", borderRadius: 5, color: "#6ee7b7", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                    title="Diagnose this metric for this entity"
                  >Diagnose</button></FtrPill>
                  <FtrPill id="deepDive" settings={ftrPills}><button
                    onClick={() => setDeepDiveTarget({ label: `${row.dimensionField}: ${row.displayName}`, entityId: row.entityId || undefined, entityField: cfg.entityField, dimensionField: row.dimensionField, dimensionValue: row.dimensionValue, dimensionSource: cfg.entityField })}
                    style={{ background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 5, color: "#7ab4ff", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                    title="Analyze recurring spikes for this entity"
                  >Deep Dive</button></FtrPill>
                  <FtrPill id="baseline" settings={ftrPills}><button
                    onClick={(e) => { e.stopPropagation(); openChip("baseline", row); }}
                    style={{ background: "rgba(255,200,0,0.08)", border: "1px solid rgba(255,200,0,0.25)", borderRadius: 5, color: "#FFC800", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                    title="Baseline comparison for this entity"
                  >Baseline</button></FtrPill>
                  <FtrPill id="heatmap" settings={ftrPills}><button
                    onClick={(e) => { e.stopPropagation(); openChip("heatmap", row); }}
                    style={{ background: "rgba(255,61,154,0.08)", border: "1px solid rgba(255,61,154,0.25)", borderRadius: 5, color: "#FF3D9A", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                    title="Time-of-day heatmap for this entity"
                  >Heatmap</button></FtrPill>
                  <FtrPill id="dimension" settings={ftrPills}><button
                    onClick={(e) => { e.stopPropagation(); openChip("dimension", row); }}
                    style={{ background: "rgba(35,165,208,0.08)", border: "1px solid rgba(35,165,208,0.25)", borderRadius: 5, color: "#23A5D0", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                    title="Break down this row by configured dimensions"
                  >Dimension</button></FtrPill>
                  <FtrPill id="impact" settings={ftrPills}><button
                    onClick={(e) => { e.stopPropagation(); openChip("impact", row); }}
                    style={{ background: "rgba(139,92,246,0.08)", border: "1px solid rgba(139,92,246,0.25)", borderRadius: 5, color: "#a78bfa", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                    title="Impact analysis for this entity"
                  >Impact</button></FtrPill>
                  <FtrPill id="anomaly" settings={ftrPills}><button
                    onClick={(e) => { e.stopPropagation(); openChip("anomaly", row); }}
                    style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.25)", borderRadius: 5, color: "#f87171", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                    title="Anomaly detection for this entity"
                  >Anomaly</button></FtrPill>
                  <FtrPill id="simulate" settings={ftrPills}><button
                    onClick={() => setSimulation({
                      metric: selectedMetric ?? (metricKey === "dt.service.request.failure_rate"
                        ? { label: metricLabel, metricKey: "dt.service.request.failure_count", denominatorKey: "dt.service.request.count", aggregation: "sum", type: "ratio", displayUnit: "pct" }
                        : { label: metricLabel, metricKey, aggregation: "avg" }),
                      target: { label: `${row.dimensionField}: ${row.displayName}`, entityId: row.entityId || undefined, entityField: cfg.entityField, dimensionField: row.dimensionField, dimensionValue: row.dimensionValue, dimensionSource: cfg.entityField },
                    })}
                    style={{ background: "rgba(167,139,250,0.12)", border: "1px solid rgba(167,139,250,0.35)", borderRadius: 5, color: "#c4b5fd", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                    title="Simulate traffic changes for this row"
                  >Simulate</button></FtrPill>
                  <FtrPill id="skills" settings={ftrPills}><button
                    onClick={() => setSkill({ persona: personaLabel, metric: metricLabel, row: row.displayName, entityId: row.entityId || undefined, dimension: row.dimensionField, dimensionValue: row.dimensionValue, ...activeRange })}
                    style={{ background: "rgba(35,165,208,0.12)", border: "1px solid rgba(35,165,208,0.35)", borderRadius: 5, color: "#7dd3fc", fontSize: 10, padding: "2px 7px", cursor: "pointer" }}
                  >Skills</button></FtrPill>
                </FtrPillGroup>
              </div>
            );
            })}
          </section>)}
        </div>

        {/* Footer */}
        {cfg && (
          <div style={{ padding: "10px 16px", borderTop: "1px solid rgba(255,255,255,0.07)" }}>
            <div style={{ fontSize: 10, color: "rgba(255,255,255,0.22)", marginBottom: 8, lineHeight: 1.5 }}>
              % chips compare <strong style={{ color: "rgba(255,255,255,0.4)" }}>current timeframe vs. previous equal-length timeframe</strong> &nbsp;·&nbsp; <span style={{ color: "#F87171" }}>▲</span> worsened &nbsp;·&nbsp; <span style={{ color: "#34D399" }}>▼</span> improved &nbsp;·&nbsp; no chip = stable (&lt;2%) or no prior data &nbsp;·&nbsp; <span style={{ color: "#FF3D9A" }}>left border</span> = anomaly intensity
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                onClick={() => openEntity(envUrl, "", cfg, undefined, undefined, undefined, buildTfParam(activeRange.from, activeRange.to))}
                style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 6, color: "#7ab4ff", fontSize: 12, padding: "5px 12px", cursor: "pointer" }}
              >
                Open {cfg.appLabel} →
              </button>
            </div>
          </div>
        )}
      </PopupWindow>
    </div>
  );

  // ── Chip modal overlays ─────────────────────────────────────────────────────
  const chipRow = activeChip?.row;
  const chipLabel = chipRow ? `${metricLabel} — ${chipRow.dimensionField}: ${chipRow.displayName}` : metricLabel;

  return (
    <>
      {createPortal(modal, document.body)}
      {simulation && <SimulationPanel key={simulation.target.label} context={simulation} onClose={() => setSimulation(null)} />}
      {deepDiveTarget && (() => {
        const metric = heatMetrics.find(item => item.label === metricLabel) ?? { label: metricLabel, metricKey, aggregation: "avg" as const };
        const metrics = heatMetrics.length ? heatMetrics : [metric];
        return <DeepDivePanel metrics={metrics} candidates={[{ metric, bucketIndex: activeBucketIndex, score: 0 }]} target={deepDiveTarget} from={activeRange.from} to={activeRange.to} bucketMs={bucketMs} riskZ={riskZ} lookback={lookback} configurableAnalysis onClose={() => setDeepDiveTarget(null)} />;
      })()}

      {/* Forecast modal */}
      {activeChip?.type === "forecast" && chipRow && (
        sparklineLoading ? createPortal(
          <div style={{ position: "fixed", inset: 0, zIndex: 100011, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <PopupStatusWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 10, padding: "24px 32px" }} onClose={() => setActiveChip(null)}><LoadingSpinner message="Loading forecast data…" /></PopupStatusWindow>
          </div>,
          document.body
        ) : sparklineError ? createPortal(
          <div style={{ position: "fixed", inset: 0, zIndex: 100011, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center" }}
            onClick={() => setActiveChip(null)}>
            <PopupStatusWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 10, padding: "24px 32px", color: "#F87171", fontSize: 13 }} onClose={() => setActiveChip(null)}>Failed to load sparkline: {sparklineError}</PopupStatusWindow>
          </div>,
          document.body
        ) : entitySparkline ? createPortal(
          <ForecastModal
            label={chipLabel}
            sparkline={entitySparkline.length > 0 ? entitySparkline : [chipRow.avgValue]}
            color="#4589FF"
            fromMs={Date.now() - 30 * 24 * 3600 * 1000}
            toMs={Date.now()}
            onClose={() => setActiveChip(null)}
            getRequeryData={makeGetRequeryData(chipRow)}
          />,
          document.body
        ) : null
      )}

      {/* Diagnose overlay */}
      {activeChip?.type === "diagnose" && chipRow && (
        sparklineLoading ? createPortal(
          <div style={{ position: "fixed", inset: 0, zIndex: 100011, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <PopupStatusWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 10, padding: "24px 32px" }} onClose={() => setActiveChip(null)}><LoadingSpinner message="Running diagnostics…" /></PopupStatusWindow>
          </div>,
          document.body
        ) : sparklineError ? createPortal(
          <div style={{ position: "fixed", inset: 0, zIndex: 100011, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center" }}
            onClick={() => setActiveChip(null)}>
            <PopupStatusWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 10, padding: "24px 32px", color: "#F87171", fontSize: 13 }} onClose={() => setActiveChip(null)}>Failed to load data: {sparklineError}</PopupStatusWindow>
          </div>,
          document.body
        ) : entitySparkline ? (
          <EntityDiagnoseOverlay
            label={chipLabel}
            personaLabel={personaLabel}
            metricLabel={metricLabel}
            entityId={chipRow.entityId || undefined}
            entityField={cfg?.entityField}
            entityName={chipRow.entityName || chipRow.displayName}
            from={activeRange.from}
            to={activeRange.to}
            rawValue={chipRow.avgValue}
            sparkline={entitySparkline.length > 0 ? entitySparkline : [chipRow.avgValue]}
            color="#4589FF"
            effectiveHigherIsBetter={higherIsBetter}
            historyControl={<AnalysisWindowControl days={historyDays} onChange={days => { setHistoryDays(days); loadEntityHistory("diagnose", chipRow, days); }} />}
            selectedRangeSegments={(() => {
              const { fetchGeo, fetchBrowser, firstField, secondField } = makeDimensionFetchers(chipRow, activeRange);
              return <EntityDiagnoseSegments key={`${chipRow.dimensionValue}:${activeRange.from}:${activeRange.to}`} fetchGeo={fetchGeo} fetchBrowser={fetchBrowser} first={selectedMetric?.drilldownDimensionFirstLabel || firstField || "First dimension"} second={selectedMetric?.drilldownDimensionSecondLabel || secondField || "Second dimension"} />;
            })()}
            onClose={() => setActiveChip(null)}
          />
        ) : null
      )}

      {/* Baseline overlay */}
      {activeChip?.type === "baseline" && chipRow && (
        sparklineLoading ? createPortal(
          <div style={{ position: "fixed", inset: 0, zIndex: 100011, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <PopupStatusWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 10, padding: "24px 32px" }} onClose={() => setActiveChip(null)}><LoadingSpinner message="Loading data…" /></PopupStatusWindow>
          </div>,
          document.body
        ) : sparklineError ? createPortal(
          <div style={{ position: "fixed", inset: 0, zIndex: 100011, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center" }}
            onClick={() => setActiveChip(null)}>
            <PopupStatusWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 10, padding: "24px 32px", color: "#F87171", fontSize: 13 }} onClose={() => setActiveChip(null)}>Failed to load data: {sparklineError}</PopupStatusWindow>
          </div>,
          document.body
        ) : entitySparkline ? (
          <EntityCostBaselineOverlay
            label={chipLabel}
            rawValue={chipRow.avgValue}
            sparkline={entitySparkline.length > 0 ? entitySparkline : [chipRow.avgValue]}
            color="#4589FF"
            effectiveHigherIsBetter={higherIsBetter}
            panel="baseline"
            historyControl={<AnalysisWindowControl days={historyDays} onChange={days => { setHistoryDays(days); loadEntityHistory("baseline", chipRow, days); }} />}
            onClose={() => setActiveChip(null)}
          />
        ) : null
      )}

      {/* Heatmap panel */}
      {activeChip?.type === "heatmap" && chipRow && cfg && (
        <KpiHeatmapPanel
          key={`${chipRow.dimensionField}:${chipRow.dimensionValue}:${activeRange.to}`}
          label={chipLabel}
          color="#4589FF"
          pos={heatmapPos}
          onDragStart={onHeatmapDragStart}
          onClose={() => setActiveChip(null)}
          getRequeryData={makeGetHeatmapData(chipRow)}
          getRequeryDataUnlimited={makeGetHeatmapData(chipRow, withNoScanLimit(execute))}
        />
      )}

      {/* Dimension modal */}
      {activeChip?.type === "dimension" && chipRow && cfg && (() => {
        const { fetchGeo, fetchBrowser, firstField, secondField, additive } = makeDimensionFetchers(chipRow);
        const frontend = cfg.queryType === "frontend";
        const firstTitle = selectedMetric?.drilldownDimensionFirstLabel?.trim() || (frontend && firstField === FRONTEND_CHART_DIMENSIONS.firstField ? "Country" : firstField || "First dimension");
        const secondTitle = selectedMetric?.drilldownDimensionSecondLabel?.trim() || (frontend && secondField === FRONTEND_CHART_DIMENSIONS.secondField ? "Browser" : secondField || "Second dimension");
        return (
          <DimensionModal
            key={`${chipRow.dimensionField}:${chipRow.dimensionValue}:${firstField}:${secondField}:${activeRange.from}:${activeRange.to}`}
            label={chipLabel}
            color="#4589FF"
            onClose={() => setActiveChip(null)}
            fetchGeo={fetchGeo}
            fetchBrowser={fetchBrowser}
            strictData
            configurableAnalysis
            firstTitle={firstTitle}
            secondTitle={secondTitle}
            displayMode={frontend || additive ? "pie" : "bars"}
            showPercentileSelector={frontend}
            formatValue={value => selectedMetric?.displayUnit ? makeMetricFmt(selectedMetric.displayUnit)(value) : formatVal(value, cfg.valueUnit)}
            showValues={!frontend && additive}
            description={frontend ? "Event-count shares" : additive ? "Share of displayed metric values (top 8)" : "Metric values · bar length shows magnitude (top 8)"}
          />
        );
      })()}

      {activeChip?.type === "impact" && chipRow && <ImpactPanel context={{
        metric: selectedMetric ?? {
          label: metricLabel,
          metricKey,
          aggregation: ["dt.service.request.count", "dt.service.request.failure_count"].includes(metricKey) ? "sum" : "avg",
        },
        heatMetrics,
        row: chipLabel,
        value: chipRow.avgValue,
        from: activeRange.from,
        to: activeRange.to,
        entityId: chipRow.entityId || undefined,
        entityName: chipRow.entityName,
        entityField: cfg?.entityField,
        dimensionField: chipRow.dimensionField,
        dimensionValue: chipRow.dimensionValue,
      }} onClose={() => setActiveChip(null)} />}

      {skill && <FtrSkillPanel context={skill} onClose={() => setSkill(null)} />}
      {/* Anomaly overlay */}
      {activeChip?.type === "anomaly" && chipRow && (
        sparklineLoading ? createPortal(
          <div style={{ position: "fixed", inset: 0, zIndex: 100011, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <PopupStatusWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 10, padding: "24px 32px" }} onClose={() => setActiveChip(null)}><LoadingSpinner message="Analyzing anomalies…" /></PopupStatusWindow>
          </div>,
          document.body
        ) : sparklineError ? createPortal(
          <div style={{ position: "fixed", inset: 0, zIndex: 100011, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center" }}
            onClick={() => setActiveChip(null)}>
            <PopupStatusWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 10, padding: "24px 32px", color: "#F87171", fontSize: 13 }} onClose={() => setActiveChip(null)}>Failed to load data: {sparklineError}</PopupStatusWindow>
          </div>,
          document.body
        ) : entitySparkline ? (
          <EntityAnomalyOverlay
            label={chipLabel}
            rawValue={chipRow.avgValue}
            sparkline={entitySparkline.length > 0 ? entitySparkline : [chipRow.avgValue]}
            color="#f87171"
            effectiveHigherIsBetter={higherIsBetter}
            historyControl={<AnalysisWindowControl days={historyDays} onChange={days => { setHistoryDays(days); loadEntityHistory("anomaly", chipRow, days); }} />}
            onClose={() => setActiveChip(null)}
          />
        ) : null
      )}
    </>
  );
}
