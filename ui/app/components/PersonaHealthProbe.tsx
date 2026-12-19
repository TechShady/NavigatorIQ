import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useDql } from "@dynatrace-sdk/react-hooks";
import type { AllQueryResults, GlobalSettings, HeatMetricConfig, PersonaId, ThresholdConfig, TimeframeInfo } from "../types";
import { computeAssessment } from "../intelligence";
import { buildCustomHeatQuery, buildDqlHeatQuery, isFrontendSessionErrorRateQuery, parseCustomHeat, parseDqlHeatResult } from "../queries";

type Records = Record<string, unknown>[];
type QueryStatus = { state: "ready"; records: Records } | { state: "loading" } | { state: "error"; message: string };
export type PersonaHealthStatus = { state: "ready"; health: "red" | "yellow" | "green" } | { state: "loading" } | { state: "error"; message: string };

function MetricQuery({ index, query, report }: { index: number; query: string; report: (index: number, status: QueryStatus) => void }) {
  const result = useDql({ query });
  useEffect(() => {
    if (result.isError) report(index, { state: "error", message: result.error.message });
    else if (result.isSuccess) report(index, { state: "ready", records: result.data.records });
    else report(index, { state: "loading" });
  }, [index, report, result.isError, result.isSuccess, result.data, result.error]);
  return null;
}

interface PersonaHealthProbeProps {
  id: PersonaId;
  behavior: PersonaId;
  generation: string;
  metrics: HeatMetricConfig[];
  unavailable: string[];
  fallbackAvailable: boolean;
  thresholds: Partial<ThresholdConfig>;
  healthScoreThresholds?: GlobalSettings["healthScoreThresholds"];
  current: AllQueryResults;
  previous: AllQueryResults;
  timeframe: TimeframeInfo;
  from: string;
  to: string;
  interval: string;
  seed: number;
  report: (id: PersonaId, generation: string, status: PersonaHealthStatus) => void;
}

export function PersonaHealthProbe({ id, behavior, generation, metrics, unavailable, fallbackAvailable, thresholds, healthScoreThresholds, current, previous, timeframe, from, to, interval, seed, report }: PersonaHealthProbeProps) {
  const [results, setResults] = useState<Record<number, QueryStatus>>({});
  const update = useCallback((index: number, status: QueryStatus) => {
    setResults((previousResults) => ({ ...previousResults, [index]: status }));
  }, []);

  const dqlMetrics = useMemo(() => metrics.filter((metric) => metric.type === "dql" || Boolean(metric.dqlQuery?.trim())).slice(0, 10), [metrics]);
  const hasStandard = metrics.some((metric) => metric.type !== "dql" && !metric.dqlQuery?.trim());
  const queries = useMemo(() => {
    const seedQuery = (query: string) => seed > 0 ? `${query}\n// r:${seed}` : query;
    return [
      ...(hasStandard ? [seedQuery(buildCustomHeatQuery(metrics, from, to, interval))] : []),
      ...dqlMetrics.map((metric) => seedQuery(buildDqlHeatQuery(metric, from, to, interval))),
    ];
  }, [metrics, dqlMetrics, hasStandard, from, to, interval, seed]);

  const status = useMemo((): PersonaHealthStatus => {
    if (unavailable.length) return { state: "error", message: `Metrics unavailable for this application: ${unavailable.join(", ")}.` };
    const states = queries.map((_, index) => results[index]);
    const failedIndex = states.findIndex((result) => result?.state === "error");
    const failed = states[failedIndex];
    if (failed?.state === "error") {
      const label = hasStandard && failedIndex === 0 ? "Metrics" : dqlMetrics[failedIndex - (hasStandard ? 1 : 0)]?.label ?? "Metric";
      return { state: "error", message: `${label} query failed: ${failed.message}` };
    }
    if (states.some((result) => !result || result.state !== "ready")) return { state: "loading" };

    const standardResult = hasStandard ? results[0] : undefined;
    const standard = standardResult?.state === "ready" ? parseCustomHeat(standardResult.records, metrics) : [];
    const dql = dqlMetrics.map((metric, index) => {
      const result = results[index + (hasStandard ? 1 : 0)];
      return result?.state === "ready" ? parseDqlHeatResult(result.records, metric) : null;
    });
    const missingIndex = dql.findIndex((metric, index) => metric === null && isFrontendSessionErrorRateQuery(dqlMetrics[index].dqlQuery));
    if (missingIndex !== -1) return { state: "error", message: `${dqlMetrics[missingIndex].label} returned no usable timeline for this timeframe.` };
    const customMetrics = [...standard, ...dql.filter((metric) => metric !== null)];
    if ((!fallbackAvailable || metrics.some(metric => metric.appScope)) && !customMetrics.some(metric => metric.timeline.length > 1)) return { state: "error", message: "Application-scoped assessment data is unavailable." };
    const assessment = computeAssessment(current, previous, behavior, thresholds, timeframe, customMetrics.length ? customMetrics : undefined, metrics, healthScoreThresholds);
    if (queries.length > 0 && customMetrics.length === 0 && !assessment.bucketDetails.some((bucket) => bucket.metrics.some((metric) => metrics.some((configured) => !configured.isTraffic && configured.label === metric.label)))) {
      return { state: "error", message: "Configured metrics returned no usable timeline for this timeframe." };
    }
    return assessment.dataAvailable ? { state: "ready", health: assessment.overallHealth } : { state: "error", message: "Assessment data is unavailable." };
  }, [queries, results, hasStandard, metrics, dqlMetrics, current, previous, behavior, thresholds, timeframe, healthScoreThresholds, unavailable, fallbackAvailable]);

  useEffect(() => { report(id, generation, status); }, [id, generation, status, report]);

  return <>{queries.map((query, index) => <MetricQuery key={index} index={index} query={query} report={update} />)}</>;
}
