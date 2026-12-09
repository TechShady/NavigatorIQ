import React from "react";
import { deepDiveTimelineBins } from "../deepDiveAnalysis";
import type { LeadingIndicator, PairAnalysis } from "../deepDiveAnalysis";

const colors = { event: "#f87171", baseline: "#60a5fa", missing: "#64748b", quiet: "#324456" };
const percent = (count: number, total: number) => total ? `${(count * 100 / total).toFixed(1)}%` : "n/a";

export function SpikeTimeline({ events, startMs, bucketMs }: { events: (boolean | null)[]; startMs: number; bucketMs: number }) {
  const bins = deepDiveTimelineBins(events, 120);
  return <figure style={{ margin: "10px 0" }}>
    <figcaption><strong>30-day spike timeline</strong> · color shows the share of valid buckets elevated in each display group</figcaption>
    <svg role="img" aria-label="30-day spike timeline. Red groups contain elevated buckets; gray groups have no valid data. The lower strip shows data coverage." viewBox={`0 0 ${bins.length} 16`} preserveAspectRatio="none" style={{ display: "block", width: "100%", height: 96, marginTop: 6 }}>
      {bins.map((bin, index) => {
        const ratio = bin.valid ? bin.elevated / bin.valid : 0;
        const intensity = ratio ? 0.3 + 0.7 * Math.sqrt(ratio) : 0;
        const color = bin.valid ? `rgb(${Math.round(50 + 198 * intensity)}, ${Math.round(68 + 45 * intensity)}, ${Math.round(86 + 27 * intensity)})` : colors.missing;
        const title = `${new Date(startMs + bin.start * bucketMs).toLocaleString()} – ${new Date(startMs + bin.end * bucketMs).toLocaleString()}: ${bin.elevated}/${bin.valid} valid buckets elevated; ${bin.valid}/${bin.end - bin.start} buckets available`;
        return <g key={bin.start}><title>{title}</title><rect x={index} y="0" width="1" height="11" fill={color} /><rect x={index} y="13" width="1" height="3" fill={colors.missing} /><rect x={index} y="13" width="1" height={3 * bin.valid / (bin.end - bin.start)} fill={colors.baseline} /></g>;
      })}
    </svg>
    <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6, fontSize: 22, marginTop: 3 }}><span>{new Date(startMs).toLocaleString()}</span><span>{new Date(startMs + events.length * bucketMs).toLocaleString()}</span></div>
    <div style={{ fontSize: 22, opacity: 0.8 }}>Dark = no spikes · red = spikes (brighter means a higher share) · gray = no data · lower strip = coverage. Groups are visual only; counts use original buckets.</div>
  </figure>;
}

interface BarSeries {
  name: string;
  color: string;
  count: number;
  total: number;
}

interface BarRow {
  label: string;
  series: BarSeries[];
}

function ComparisonBars({ title, rows }: { title: string; rows: BarRow[] }) {
  if (!rows.length) return null;
  return <figure style={{ margin: "10px 0" }}>
    <figcaption><strong>{title}</strong> · percentage of eligible buckets</figcaption>
    <div style={{ fontSize: 22, opacity: 0.8 }}>Scale: 0–100% · counts and denominators shown for each bar</div>
    {rows.map(row => <div key={row.label} style={{ marginTop: 8, breakInside: "avoid" }}>
      <strong>{row.label}</strong>
      {row.series.map(series => <div key={series.name} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 2, flexWrap: "wrap" }}>
        <span style={{ width: 240, maxWidth: "100%", fontSize: 22 }}>{series.name}</span>
        <svg aria-hidden="true" viewBox="0 0 100 8" preserveAspectRatio="none" style={{ width: "100%", maxWidth: 500, height: 18, flex: "1 1 200px", minWidth: 0 }}>
          <rect x="0" y="0" width="100" height="8" fill={colors.quiet} />
          {series.total > 0 && <rect x="0" y="0" width={100 * series.count / series.total} height="8" fill={series.color} />}
        </svg>
        <span style={{ fontSize: 22 }}>{series.count}/{series.total} ({percent(series.count, series.total)})</span>
      </div>)}
    </div>)}
  </figure>;
}

export function IndicatorChart({ indicators, title }: { indicators: LeadingIndicator[]; title: string }) {
  return <ComparisonBars title={title} rows={indicators.map(indicator => ({
    label: indicator.label,
    series: [
      { name: "Before spikes", color: colors.event, count: indicator.count, total: indicator.eligible },
      { name: "Before non-spikes", color: colors.baseline, count: indicator.baselineCount, total: indicator.baselineEligible },
    ],
  }))} />;
}

export function PairChart({ pairs, primaryLabel }: { pairs: PairAnalysis[]; primaryLabel: string }) {
  return <ComparisonBars title="Pair co-occurrence" rows={pairs.map(pair => ({
    label: `${primaryLabel} + ${pair.label}`,
    series: [
      { name: "All comparable", color: colors.event, count: pair.count, total: pair.valid },
      { name: "Primary spikes", color: colors.baseline, count: pair.count, total: pair.primaryCount },
    ],
  }))} />;
}
