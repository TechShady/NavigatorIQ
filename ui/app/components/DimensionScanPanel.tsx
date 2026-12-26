import React, { useEffect, useState } from "react";
import type { HeatMetricConfig } from "../types";
import { analyzePairLeading } from "../deepDiveAnalysis";
import { analyzeDominant, scanDimensions } from "./DimensionScanData";
import { useDetailQuery } from "./SegmentQueryContext";
import type { DimensionGroup, DimensionScanResult } from "./DimensionScanData";
import { formatQueryError, isScanLimitError } from "./HistoryChunkRetry";
import { withNoScanLimit } from "./DqlDrillData";

interface Props {
  metrics: HeatMetricConfig[];
  endMs: number;
  bucketMs: number;
  analysisDays: number;
  riskZ: number;
  lookback: number;
}

const card: React.CSSProperties = { padding: "12px 14px", background: "rgba(255,255,255,0.04)", borderRadius: 8, lineHeight: 1.5 };
const pct = (count: number, total: number) => total ? `${(count * 100 / total).toFixed(1)}%` : "unavailable";

function DetailedFinding({ group, riskZ, lookback, bucketMs }: { group: DimensionGroup; riskZ: number; lookback: number; bucketMs: number }) {
  const detail = group.detailed;
  const analysis = analyzeDominant(group, riskZ, lookback, bucketMs);
  if (!detail || !analysis) return null;
  const lead = analysis.metric?.indicators[0];
  return <div style={{ marginTop: 8 }}>
    <strong>Dominant recurring row: {detail.name}</strong>
    <div>Ranked by episode count, then elevated buckets, among rows with at least 20 valid buckets, three elevated buckets and either two episodes or three consecutive elevated buckets. {detail.basis === "risk" ? "Relative-risk findings take precedence." : "Selected by its warning-threshold history because no relative-risk row qualified."} Leading indicators and pairs use relative-risk scores.</div>
    <div><strong>Leading indicators:</strong> {lead
      ? <>{lead.label} preceded {lead.count}/{lead.eligible} elevated buckets ({pct(lead.count, lead.eligible)}), versus {lead.baselineCount}/{lead.baselineEligible} normal buckets ({pct(lead.baselineCount, lead.baselineEligible)}); {lead.episodeCount}/{lead.episodeEligible} eligible episode starts.</>
      : "No comparable preceding signal was found."}</div>
    <div><strong>Later-period validation:</strong> {analysis.watchpoint
      ? <>{analysis.watchpoint.label}: {analysis.watchpoint.hits}/{analysis.watchpoint.alarms} alerts preceded a spike; {analysis.watchpoint.hits}/{analysis.watchpoint.spikes} spike windows had an alert, lift {analysis.watchpoint.lift.toFixed(2)}×. The indicator was selected on the first two-thirds and tested on the later third; the row was selected using the entire history.</>
      : "No leading signal met the held-out support and lift criteria."}</div>
    <div><strong>Metric pairs:</strong> {analysis.pairs.length === 0 && "No jointly elevated compatible metric pair was found."}</div>
    {analysis.pairs.map((pair, index) => {
      const other = pair.first === detail.series[0].label ? pair.second : pair.first;
      const otherIndex = detail.series.findIndex((series, i) => i > 0 && series.label === other);
      const pairLead = otherIndex < 0 ? undefined : analyzePairLeading(detail.series, 0, otherIndex, riskZ, lookback)[0];
      return <div key={`${other}:${index}`} style={{ marginLeft: 12 }}>
        {pair.first} + {pair.second}: {pair.together}/{pair.valid} comparable buckets ({pct(pair.together, pair.valid)}), {pair.episodes} joint episodes, lift {pair.lift.toFixed(2)}×.
        {" "}{pairLead ? `${pairLead.label} preceded ${pairLead.count}/${pairLead.eligible} joint elevated buckets versus ${pairLead.baselineCount}/${pairLead.baselineEligible} non-joint buckets.` : "No comparable pair precursor was found."}
      </div>;
    })}
    {detail.errors.length > 0 && <div role="alert">Unavailable related histories: {detail.errors.join(" · ")}</div>}
    <div style={{ marginTop: 6 }}><strong>Affected-event dimensions</strong></div>
    {!detail.breakdowns.length && <div>Unavailable: no verified event-level threshold and configured frontend chart dimensions are available for this row. Aggregate metric values are not event counts.</div>}
    {detail.breakdowns.map((breakdown, index) => <div key={`${breakdown.label}:${index}`}>
      <strong>{breakdown.label}:</strong> {breakdown.error ? `unavailable — ${breakdown.error}` : <>
        {" "}{breakdown.hotAffected}/{breakdown.hotTotal} measurable events met the warning threshold in {detail.basis === "risk" ? "relative-risk elevated" : "warning-threshold"} buckets; {breakdown.normalAffected}/{breakdown.normalTotal} in the remaining valid buckets.
        {" "}{(breakdown.hotAffected ?? 0) < 20 ? "Fewer than 20 affected events; shares are insufficient for interpretation." : <>
          Shares among affected events in elevated buckets: {breakdown.slices?.filter(slice => slice.hot > 0).slice(0, 5).map(slice =>
            `${slice.unclassified ? "Unclassified" : slice.name} ${slice.hot}/${breakdown.hotAffected} (${pct(slice.hot, breakdown.hotAffected ?? 0)}; normal ${slice.normal}/${breakdown.normalAffected}, ${pct(slice.normal, breakdown.normalAffected ?? 0)})`).join(" · ")}.
          {" "}Unclassified: {breakdown.slices?.filter(slice => slice.unclassified).reduce((sum, slice) => sum + slice.hot, 0) ?? 0}/{breakdown.hotAffected}. Remaining categories are included in the denominator. {(breakdown.normalAffected ?? 0) < 20 && "The comparison baseline has fewer than 20 affected events."}
        </>}
      </>}
    </div>)}
  </div>;
}

export function DimensionScanPanel({ metrics, endMs, bucketMs, analysisDays, riskZ, lookback }: Props) {
  const execute = useDetailQuery();
  const [noScanLimit, setNoScanLimit] = useState(false);
  const [scanLimitHit, setScanLimitHit] = useState(false);
  const key = JSON.stringify([metrics, endMs, bucketMs, analysisDays, riskZ, lookback]);
  const [request, setRequest] = useState<{ key: string; id: number } | null>(null);
  const [result, setResult] = useState<{ key: string; data: DimensionScanResult } | null>(null);
  const [status, setStatus] = useState<{ key: string; text: string } | null>(null);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  useEffect(() => {
    if (!request || request.key !== key) return;
    let active = true;
    setResult(null);
    setError(null);
    setScanLimitHit(false);
    setStatus({ key, text: "Starting dimension scan…" });
    const executor = noScanLimit ? withNoScanLimit(execute) : execute;
    scanDimensions(metrics, endMs, bucketMs, analysisDays, riskZ, lookback, () => active, text => {
      if (active) setStatus({ key, text });
    }, executor).then(data => {
      if (active) setResult({ key, data });
    }).catch(reason => {
      if (active) {
        setError({ key, text: formatQueryError(reason) });
        if (isScanLimitError(reason) && !noScanLimit) setScanLimitHit(true);
      }
    }).finally(() => {
      if (active) setStatus(null);
    });
    return () => { active = false; };
  }, [request, key, execute, noScanLimit]);
  const running = status?.key === key;
  const data = result?.key === key ? result.data : null;
  return <div style={card}>
    <strong>Dimension recurrence scan · opt-in</strong>
    <div>Scan up to 25 values per metric and Follow the Red dimension. This may run many queries and consume Grail resources.</div>
    <button type="button" disabled={running} onClick={() => setRequest(previous => ({ key, id: (previous?.id ?? 0) + 1 }))} style={{ marginTop: 6, background: "#315795", border: 0, borderRadius: 5, color: "#fff", padding: "5px 8px", cursor: "pointer", fontSize: "inherit" }}>
      {data ? "Run dimension scan again" : "Run dimension scan"}
    </button>
    {running && <><div role="status">{status?.text}</div><button type="button" style={{ fontSize: "inherit" }} onClick={() => { setRequest(null); setStatus(null); }}>Cancel scan</button></>}
    {error?.key === key && <div role="alert">Dimension scan failed: {error.text}{scanLimitHit && <button type="button" onClick={() => { setError(null); setScanLimitHit(false); setNoScanLimit(true); setRequest({ key, id: Date.now() }); }} style={{ display: "block", marginTop: 6, padding: "3px 10px", fontSize: "inherit", background: "rgba(255,167,38,0.12)", border: "1px solid rgba(255,167,38,0.4)", borderRadius: 4, color: "#FFA726", cursor: "pointer", fontFamily: "inherit" }}>Retry without scan limit (may increase costs)</button>}</div>}
    {data && <>
      <div>History: {new Date(data.startMs).toLocaleString()} – {new Date(data.endMs).toLocaleString()}. Candidate selection uses the highest whole-window aggregate (lowest for inverted metrics), not recurrence; rare recurring rows may be missed. Frontend discovery excludes non-positive aggregate values. Configured row queries may impose their own filters or limits.</div>
      <div>Each row is scored against its own mean and standard deviation; missing buckets split episodes and are excluded from denominators. Affected-event counts exclude events without a measurable metric sample; unclassified dimension values remain in the denominator. Results describe associations, not causes or prediction guarantees. Country and browser shares are independent, not intersections.</div>
      {data.excluded.length > 0 && <div>Excluded metrics: {data.excluded.join(" · ")}</div>}
      {!data.groups.length && <div>No compatible Follow the Red dimensions were available.</div>}
      {data.groups.map((group, index) => <details key={`${group.metric.label}:${group.field}:${index}`} style={{ marginTop: 9 }}>
        <summary style={{ cursor: "pointer" }}><strong>{group.metric.label} · {group.field}</strong> — {group.candidates.filter(candidate => candidate.analysis).length}/{group.candidates.length} selected rows analyzed{group.truncated ? "; more than 25 candidates, truncated" : ""}{group.error ? "; scan incomplete" : ""}</summary>
        {group.custom && <div>Configured row identity and filtering depend on the user-supplied DQL; its own limits may hide additional rows.</div>}
        {group.error && <div role="alert">{group.error}</div>}
        {group.candidates.map((candidate, candidateIndex) => <div key={`${candidate.target.dimensionValue ?? candidate.name}:${candidateIndex}`} style={{ marginTop: 5 }}>
          <strong>{candidate.name}:</strong> {candidate.error ? `history unavailable — ${candidate.error}` : candidate.analysis ? <>
            {candidate.analysis.elevated}/{candidate.analysis.valid} valid buckets relatively elevated ({pct(candidate.analysis.elevated, candidate.analysis.valid)}); {candidate.analysis.episodes} episodes; longest {candidate.analysis.longestEpisode} consecutive buckets; {candidate.analysis.valid}/{candidate.series?.values.length} history buckets covered.
            {" "}{candidate.warning && <>Warning threshold met in {candidate.warning.elevated}/{candidate.warning.valid} valid buckets ({pct(candidate.warning.elevated, candidate.warning.valid)}); {candidate.warning.episodes} episodes; longest {candidate.warning.longestEpisode} consecutive buckets.</>}
            {" "}{candidate.analysis.valid < 20 || candidate.analysis.elevated < 3 ? "Insufficient support for a reliable recurring finding." : ""}
          </> : "History not completed."}
        </div>)}
        <DetailedFinding group={group} riskZ={riskZ} lookback={lookback} bucketMs={bucketMs} />
        {!group.detailed && !group.error && <div>No row met the minimum support for detailed recurring analysis.</div>}
      </details>)}
      <div>Detailed leading indicators, pairs and affected-event dimensions are evaluated only for the strongest supported row in each metric/dimension section. Scope-compatible histories only; configured custom rows do not imply shared identity across metrics. Multiple comparisons and overlapping buckets can produce apparent patterns.</div>
    </>}
  </div>;
}
