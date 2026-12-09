import React, { useEffect, useMemo } from "react";
import { analyzeAllBucketPatterns } from "../deepDiveAnalysis";
import type { DeepDiveSeries } from "../deepDiveAnalysis";
import { validateWatchpoint } from "../deepDiveEvidence";
import type { Watchpoint } from "../deepDiveEvidence";
import type { InvestigationHistory } from "../investigateNext";

interface Props {
  series: DeepDiveSeries[];
  errors: string[];
  startMs: number;
  endMs: number;
  selectedFromMs: number;
  selectedToMs: number;
  bucketMs: number;
  riskZ: number;
  lookback: number;
  renderSaveWatchpoint?: (seriesIndex: number, watchpoint: Watchpoint) => React.ReactNode;
  onInvestigationHistory?: (history: InvestigationHistory[]) => void;
}

const card: React.CSSProperties = { padding: "12px 14px", background: "rgba(255,255,255,0.04)", borderRadius: 8, lineHeight: 1.5 };
const pct = (count: number, total: number) => total ? `${(count * 100 / total).toFixed(1)}%` : "unavailable";

export function AllBucketPatternsReport({ series, errors, startMs, endMs, selectedFromMs, selectedToMs, bucketMs, riskZ, lookback, renderSaveWatchpoint, onInvestigationHistory }: Props) {
  const analysis = useMemo(() => {
    const length = series[0]?.values.length ?? 0;
    const start = Math.max(0, Math.min(length, Math.floor((selectedFromMs - startMs) / bucketMs)));
    const end = Math.max(start, Math.max(0, Math.min(length, Math.ceil((selectedToMs - startMs) / bucketMs))));
    const patterns = analyzeAllBucketPatterns(series, riskZ, lookback, start, end);
    const bucketsPerDay = 86400000 / bucketMs;
    const watchpoints = patterns.metrics.map(metric => validateWatchpoint(series, metric.seriesIndex, riskZ, lookback, bucketsPerDay));
    return { ...patterns, watchpoints };
  }, [series, startMs, selectedFromMs, selectedToMs, bucketMs, riskZ, lookback]);
  useEffect(() => {
    onInvestigationHistory?.(analysis.metrics.map(metric => ({
      label: metric.label, episodes: metric.episodes, elevated: metric.elevated,
      valid: metric.valid, total: analysis.totalBuckets, scope: metric.scope,
    })));
  }, [analysis, onInvestigationHistory]);

  return <>
    <div style={card}>
      <strong>All-Bucket Patterns · Persona-wide</strong>
      <div>History: {new Date(startMs).toLocaleString()} – {new Date(endMs).toLocaleString()} · {bucketMs / 60000}-minute buckets · risk ≥ {riskZ}σ · leading window: {lookback} buckets.</div>
      <div>Selected timeframe: {new Date(selectedFromMs).toLocaleString()} – {new Date(selectedToMs).toLocaleString()}. Its context counts cover {analysis.selectedBuckets} history buckets that overlap the selection, including partially overlapping edge buckets.</div>
      <div>Each metric is scored against its own historical mean and standard deviation. Missing data is excluded, not treated as normal. These patterns are associations, not proof of cause or prediction guarantees.</div>
      {errors.length > 0 && <div role="alert" style={{ color: "#FBBF24", marginTop: 6 }}>Unavailable series: {errors.join(" · ")}</div>}
    </div>
    <div style={card}>
      <strong>Recurring signals and leading indicators</strong>
      <div>Non-traffic metrics are ranked by distinct elevated episodes, then elevated buckets. Traffic metrics can still be leading indicators. Missing buckets split episodes.</div>
      {!analysis.metrics.length ? <div>No usable non-traffic metric histories are available.</div> : analysis.metrics.map((metric, index) => {
        const watchpoint = analysis.watchpoints[index];
        const indicator = metric.indicators[0];
        return <details key={metric.seriesIndex} style={{ marginTop: 10 }}>
          <summary style={{ cursor: "pointer" }}>
            {metric.label}: {metric.episodes} episodes · {metric.elevated}/{metric.valid} elevated valid buckets ({pct(metric.elevated, metric.valid)})
          </summary>
          <div style={{ marginTop: 6 }}>
            <strong>Executive summary</strong>
            <div>
              {metric.valid
                ? <>{metric.label} was elevated in {pct(metric.elevated, metric.valid)} of valid historical buckets across {metric.episodes} {metric.episodes === 1 ? "episode" : "episodes"} ({metric.valid}/{analysis.totalBuckets} buckets covered; {metric.scope}). </>
                : <>There is not enough valid history to assess {metric.label} ({metric.scope}). </>}
              {metric.selectedValid
                ? <>In the selected timeframe, {metric.selectedElevated}/{metric.selectedValid} valid overlapping buckets were elevated ({metric.selectedValid}/{analysis.selectedBuckets} covered). </>
                : <>No valid overlapping buckets are available for the selected timeframe. </>}
              {indicator
                ? <>Among observed precursors, {indicator.label} preceded {indicator.count}/{indicator.eligible} comparable elevated buckets ({pct(indicator.count, indicator.eligible)}){indicator.baselineEligible ? ` versus ${indicator.baselineCount}/${indicator.baselineEligible} non-elevated buckets (${pct(indicator.baselineCount, indicator.baselineEligible)})` : "; no comparable non-elevated baseline was available"}. </>
                : <>No preceding elevated signals were found in comparable buckets. </>}
              {watchpoint
                ? <>In later-period validation, {watchpoint.label} alerts preceded a spike in {watchpoint.hits}/{watchpoint.alarms} valid alert windows ({pct(watchpoint.hits, watchpoint.alarms)}); {watchpoint.hits}/{watchpoint.spikes} spike windows had an alert ({pct(watchpoint.hits, watchpoint.spikes)}). </>
                : <>No leading signal met the later-period validation criteria. </>}
              These associations do not establish cause or guarantee future predictions.
            </div>
          </div>
          <div>Scope: {metric.scope}. Coverage: {metric.valid}/{analysis.totalBuckets} historical buckets. Selected timeframe: {metric.selectedElevated}/{metric.selectedValid} elevated valid buckets ({metric.selectedValid}/{analysis.selectedBuckets} covered).</div>
          <div style={{ marginTop: 6 }}><strong>Leading indicators</strong> · ranked by difference from the non-spike baseline, then episode support.</div>
          {!metric.indicators.length ? <div>No preceding elevated signals were found in comparable buckets.</div> : <ul style={{ margin: "5px 0", paddingLeft: 20 }}>
            {metric.indicators.map((indicator, indicatorIndex) => <li key={`${indicator.label}:${indicatorIndex}`}>
              {indicator.label}: {indicator.count}/{indicator.eligible} spike buckets ({pct(indicator.count, indicator.eligible)}) versus {indicator.baselineCount}/{indicator.baselineEligible} non-spike buckets ({pct(indicator.baselineCount, indicator.baselineEligible)}); preceded {indicator.episodeCount}/{indicator.episodeEligible} eligible episode starts. Median lead: {indicator.medianLeadBuckets === null ? "unavailable" : `${(indicator.medianLeadBuckets * bucketMs / 60000).toFixed(1)} minutes`}. Scope: {series.find(item => item.label === indicator.label)?.scope ?? "unknown"}.
            </li>)}
          </ul>}
          <div>Episode starts at the history boundary or after a data gap are excluded from onset support. Bucket comparisons can overlap and are not independent samples.</div>
          <div style={{ marginTop: 6 }}><strong>Later-period validation</strong></div>
          {watchpoint ? <div>{watchpoint.label} was chosen using the first two-thirds of history. In the later third, {watchpoint.hits}/{watchpoint.alarms} alerts preceded a spike ({pct(watchpoint.hits, watchpoint.alarms)} precision); {watchpoint.hits}/{watchpoint.spikes} spike windows had an alert ({pct(watchpoint.hits, watchpoint.spikes)} recall). Lift: {watchpoint.lift.toFixed(2)}×; {watchpoint.total} valid non-overlapping windows. {watchpoint.interval ? `The 95% daily-block interval for the spike rate following an alert is ${(watchpoint.interval.precisionLow * 100).toFixed(1)}–${(watchpoint.interval.precisionHigh * 100).toFixed(1)}% across ${watchpoint.interval.days} sufficiently covered days.` : "A daily-block confidence interval could not be estimated."}</div>
            : <div>Insufficient evidence for a validated leading signal, or no candidate retained lift above 1 in the later period.</div>}
          {watchpoint && renderSaveWatchpoint?.(metric.seriesIndex, watchpoint)}
        </details>;
      })}
    </div>
    <div style={card}>
      <strong>Common metric pairs</strong>
      <div>All non-traffic pairs are considered across the complete history, not only in a selected spike bucket. Ranked by joint episodes, then lift. Lift compares the joint rate with the rate expected from each metric’s marginal frequency in the same comparable buckets.</div>
      {!analysis.pairs.length ? <div>No simultaneously elevated pairs were found in comparable buckets.</div> : <ol style={{ paddingLeft: 22 }}>
        {analysis.pairs.map((pair, index) => <li key={`${pair.first}:${pair.second}:${index}`} style={{ marginBottom: 8 }}>
          <strong>{pair.first} + {pair.second}</strong>: {pair.together}/{pair.valid} comparable buckets ({pct(pair.together, pair.valid)}), across {pair.episodes} joint episodes. {pair.first}: {pair.firstElevated}/{pair.valid}; {pair.second}: {pair.secondElevated}/{pair.valid}. Lift: {pair.lift.toFixed(2)}×.
          <div>Scopes: {pair.firstScope}; {pair.secondScope}.</div>
        </li>)}
      </ol>}
      <div>Rare pairs can have high lift with little support. Multiple comparisons, overlapping buckets and changing baselines can produce apparent patterns; verify against independent evidence and future data.</div>
    </div>
  </>;
}
