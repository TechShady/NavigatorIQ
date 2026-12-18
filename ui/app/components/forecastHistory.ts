export function prepareForecastHistory(values: number[], offset: number, durationMs: number, forecastDurationMs: number, fallbackBucketMs: number) {
  const valid = (value: number | undefined) => value !== undefined && Number.isFinite(value);
  const bucketMs = values.length > 0 && durationMs > 0 ? durationMs / values.length : fallbackBucketMs;
  const firstValid = values.findIndex(valid);
  let lastValid = values.length - 1;
  while (lastValid >= 0 && !valid(values[lastValid])) lastValid--;
  if (firstValid < 0 || lastValid < 0)
    return { history: [], bucketMs, excludedLeadingPoints: 0, excludedPoints: 0, interpolatedPoints: 0, forecastBuckets: 0 };

  const extraOffset = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0;
  let firstIncluded = firstValid + 1;
  while (firstIncluded <= lastValid && !valid(values[firstIncluded])) firstIncluded++;
  let lastIncluded = lastValid - 1 - extraOffset;
  while (lastIncluded >= firstIncluded && !valid(values[lastIncluded])) lastIncluded--;

  const history = lastIncluded >= firstIncluded ? values.slice(firstIncluded, lastIncluded + 1) : [];
  let interpolatedPoints = 0;
  for (let index = 0; index < history.length; index++) {
    if (valid(history[index])) continue;
    let previous = index - 1;
    while (previous >= 0 && !valid(history[previous])) previous--;
    let next = index + 1;
    while (next < history.length && !valid(history[next])) next++;
    if (previous < 0 || next >= history.length) continue;
    const ratio = (index - previous) / (next - previous);
    history[index] = history[previous] + (history[next] - history[previous]) * ratio;
    interpolatedPoints++;
  }
  const excludedLeadingPoints = firstIncluded;
  const excludedPoints = lastIncluded >= firstIncluded ? values.length - lastIncluded - 1 : values.length - firstIncluded;
  const forecastBuckets = history.length >= 2
    ? Math.max(2, Math.round(forecastDurationMs / bucketMs)) + excludedPoints
    : 0;
  return { history, bucketMs, excludedLeadingPoints, excludedPoints, interpolatedPoints, forecastBuckets };
}
