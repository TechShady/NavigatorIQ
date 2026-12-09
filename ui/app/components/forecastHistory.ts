export function prepareForecastHistory(values: number[], offset: number, durationMs: number, forecastDurationMs: number, fallbackBucketMs: number) {
  const valid = (value: number) => value != null && Number.isFinite(value);
  const fullHistory = values.filter(valid);
  const history = (offset === 0 ? values : values.slice(0, -offset)).filter(valid);
  const bucketMs = fullHistory.length > 0 ? durationMs / fullHistory.length : fallbackBucketMs;
  const excludedPoints = fullHistory.length - history.length;
  const forecastBuckets = history.length >= 2
    ? Math.max(2, Math.round(forecastDurationMs / bucketMs)) + excludedPoints
    : 0;
  return { history, bucketMs, excludedPoints, forecastBuckets };
}
