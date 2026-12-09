import type { Assessment, AssessmentItem, HeatMetricConfig } from "./types";

export interface InvestigationPriority {
  item: AssessmentItem;
  bucketIndex?: number;
  peakZ?: number;
  elevatedBuckets: number;
  displayedBuckets: number;
  history?: InvestigationHistory;
}

export interface InvestigationHistory {
  label: string;
  episodes: number;
  elevated: number;
  valid: number;
  total: number;
  scope: string;
}

export function investigationKey(persona: string, from: string, to: string, bucketMs: number, riskZ: number, lookback: number, metrics: HeatMetricConfig[]): string {
  return JSON.stringify([persona, from, to, bucketMs, riskZ, lookback, metrics]);
}

export const historySupportsRanking = (history: InvestigationHistory | undefined): boolean =>
  Boolean(history && history.valid >= 20 && history.total > 0 && history.valid / history.total >= 0.75);

export function rankInvestigations(assessment: Assessment, riskZ: number, history: InvestigationHistory[] = []): InvestigationPriority[] {
  return [...assessment.redItems, ...assessment.yellowItems].map(item => {
    const observed = item.metricLabel ? assessment.bucketDetails.flatMap(bucket => {
      const matches = bucket.metrics.filter(value => value.label === item.metricLabel && !value.isTraffic && Number.isFinite(value.zScore));
      return matches.length === 1 ? [{ bucketIndex: bucket.bucketIndex, z: matches[0].zScore }] : [];
    }) : [];
    const peak = observed.reduce<(typeof observed)[number] | undefined>((best, next) => !best || next.z > best.z ? next : best, undefined);
    const historyMatches = history.filter(value => value.label === item.metricLabel && value.valid > 0);
    return {
      item, bucketIndex: peak?.bucketIndex, peakZ: peak?.z,
      elevatedBuckets: observed.filter(value => value.z >= riskZ).length,
      displayedBuckets: observed.length,
      history: historyMatches.length === 1 ? historyMatches[0] : undefined,
    };
  }).sort((a, b) => (a.item.severity === b.item.severity ? 0 : a.item.severity === "red" ? -1 : 1)
    || Number(historySupportsRanking(b.history)) - Number(historySupportsRanking(a.history))
    || (historySupportsRanking(b.history) ? b.history?.episodes ?? 0 : 0) - (historySupportsRanking(a.history) ? a.history?.episodes ?? 0 : 0)
    || b.elevatedBuckets - a.elevatedBuckets || (b.peakZ ?? -Infinity) - (a.peakZ ?? -Infinity));
}
