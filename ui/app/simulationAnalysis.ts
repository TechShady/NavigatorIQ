export interface SimulationPoint {
  traffic: number;
  value: number;
}

export interface SimulationResult {
  points: SimulationPoint[];
  coverage: number;
  baselineTraffic: number;
  baselineValue: number;
  scenarioTraffic: number;
  estimate: number | null;
  lower: number | null;
  upper: number | null;
  pcc: number | null;
  validationImprovement: number | null;
  extrapolated: boolean;
  reason?: string;
  constantRate: boolean;
  linearFallback: boolean;
}

function pairedPoints(traffic: (number | null)[], values: (number | null)[], maximum?: number): SimulationPoint[] {
  const points: SimulationPoint[] = [];
  for (let i = 0; i < traffic.length; i++) {
    const x = traffic[i], y = values[i];
    if (typeof x === "number" && Number.isFinite(x) && x >= 0 && typeof y === "number" && Number.isFinite(y) && y >= 0 && (maximum === undefined || y <= maximum))
      points.push({ traffic: x, value: y });
  }
  return points;
}

const mean = (items: number[]) => items.reduce((a, b) => a + b, 0) / items.length;

function fit(data: SimulationPoint[]) {
  const mx = mean(data.map(p => p.traffic)), my = mean(data.map(p => p.value));
  const xx = data.reduce((s, p) => s + (p.traffic - mx) ** 2, 0);
  const yy = data.reduce((s, p) => s + (p.value - my) ** 2, 0);
  const xy = data.reduce((s, p) => s + (p.traffic - mx) * (p.value - my), 0);
  if (xx <= 1e-12 || yy <= 1e-12) return null;
  return { mx, my, xx, slope: xy / xx, pcc: xy / Math.sqrt(xx * yy) };
}

export function compareSimulationPeriods(traffic: (number | null)[], values: (number | null)[], maximum?: number) {
  if (traffic.length !== values.length) throw new Error("Simulation inputs must have matching intervals.");
  const split = Math.max(0, traffic.length - 168);
  const period = (start: number, end: number) => {
    const points = pairedPoints(traffic.slice(start, end), values.slice(start, end), maximum);
    const pcc = points.length >= 24 && points.length >= (end - start) * 0.5 ? fit(points)?.pcc ?? null : null;
    return { pcc, paired: points.length, hours: end - start };
  };
  return { earlier: period(0, split), recent: period(split, traffic.length) };
}

export function simulateTraffic(traffic: (number | null)[], values: (number | null)[], increase: number, rate: boolean, maximum?: number, options?: { force?: boolean }): SimulationResult {
  if (traffic.length !== values.length || !Number.isFinite(increase) || increase < -100)
    throw new Error("Simulation inputs must have matching intervals and a valid traffic change.");
  const points = pairedPoints(traffic, values, maximum);
  const baselineTraffic = points.length ? mean(points.map(p => p.traffic)) : 0;
  const baselineValue = points.length ? mean(points.map(p => p.value)) : 0;
  const scenarioTraffic = baselineTraffic * (1 + increase / 100);
  if (!Number.isFinite(scenarioTraffic)) throw new Error("Traffic change is too large to calculate.");
  const result: SimulationResult = {
    points, coverage: traffic.length ? points.length / traffic.length : 0, baselineTraffic, baselineValue, scenarioTraffic,
    estimate: null, lower: null, upper: null, pcc: null, validationImprovement: null, extrapolated: false, constantRate: false, linearFallback: false,
  };
  if (points.length && baselineTraffic > 0) {
    result.extrapolated = scenarioTraffic < Math.min(...points.map(p => p.traffic)) || scenarioTraffic > Math.max(...points.map(p => p.traffic));
  }
  const unavailable = (reason: string): SimulationResult => {
    if (rate && points.length >= 12 && baselineTraffic > 0) {
      result.estimate = baselineValue;
      result.constantRate = true;
      result.reason = `${reason} Showing a constant-rate assumption, not a load-based prediction.`;
    } else result.reason = reason;
    return result;
  };
  if (points.length < 24 || (!options?.force && result.coverage < 0.5))
    return unavailable(`Insufficient aligned history: ${points.length} of ${traffic.length} hours have both values. At least ${Math.max(24, Math.ceil(traffic.length * 0.5))} paired hours (24 minimum and 50% coverage) are required. Check telemetry and retention, or select a row with more complete history.`);
  if (baselineTraffic <= 0) return unavailable("Traffic must be greater than zero.");
  const full = fit(points);
  if (!full) return unavailable("Traffic or metric history has insufficient variation.");
  result.pcc = full.pcc;
  const split = Math.floor(points.length * 0.8);
  const train = fit(points.slice(0, split));
  if (!train) return unavailable("The training period has insufficient variation.");
  const heldOut = points.slice(split);
  const baselineError = mean(heldOut.map(p => Math.abs(p.value - train.my)));
  const modelError = mean(heldOut.map(p => Math.abs(p.value - (train.my + train.slope * (p.traffic - train.mx)))));
  result.validationImprovement = baselineError > 0 ? 1 - modelError / baselineError : null;
  const failures: string[] = [];
  if (Math.abs(full.pcc) < 0.3)
    failures.push(`Hourly traffic and metric values have a weak linear relationship (PCC ${full.pcc.toFixed(2)}; magnitude must be at least 0.30).`);
  if (result.validationImprovement === null)
    failures.push("The held-out comparison is unavailable because the constant baseline had no error.");
  else if (result.validationImprovement <= 0)
    failures.push(`The model did not outperform a constant baseline on held-out history (${(result.validationImprovement * 100).toFixed(1)}% improvement; must be above 0%).`);
  if (failures.length) {
    // Linear fallback: when PCC shows real correlation but model validation failed,
    // use the full-data regression line rather than showing nothing.
    if (!rate && Math.abs(full.pcc) >= 0.3) {
      const fallbackEstimate = full.my + full.slope * (scenarioTraffic - full.mx);
      if (Number.isFinite(fallbackEstimate) && fallbackEstimate >= 0 && (maximum === undefined || fallbackEstimate <= maximum)) {
        result.estimate = fallbackEstimate;
        result.linearFallback = true;
        result.reason = `Linear estimate — model validation did not pass (${failures.join(" ")})`;
        const residual = Math.sqrt(points.reduce((sum, p) => sum + (p.value - (full.my + full.slope * (p.traffic - full.mx))) ** 2, 0) / (points.length - 2));
        const margin = 1.96 * residual * Math.hypot(1, 1 / Math.sqrt(points.length), (scenarioTraffic - full.mx) / Math.sqrt(full.xx));
        if (Number.isFinite(margin) && Number.isFinite(fallbackEstimate + margin)) {
          result.lower = Math.max(0, fallbackEstimate - margin);
          result.upper = maximum === undefined ? fallbackEstimate + margin : Math.min(maximum, fallbackEstimate + margin);
        }
        return result;
      }
    }
    return unavailable(`${failures.join(" ")} Try a history period with varying traffic or a different row-scoped traffic signal; neither guarantees a prediction.`);
  }
  const estimate = full.my + full.slope * (scenarioTraffic - full.mx);
  if (!Number.isFinite(estimate) || estimate < 0 || (maximum !== undefined && estimate > maximum))
    return unavailable(`The linear model predicts ${Number.isFinite(estimate) && estimate < 0 ? "a negative value" : "a value"} outside the metric's valid range. Try a traffic change closer to the observed range; the estimate cannot be shown as a valid metric.`);
  const residual = Math.sqrt(points.reduce((sum, p) => sum + (p.value - (full.my + full.slope * (p.traffic - full.mx))) ** 2, 0) / (points.length - 2));
  const margin = 1.96 * residual * Math.hypot(1, 1 / Math.sqrt(points.length), (scenarioTraffic - full.mx) / Math.sqrt(full.xx));
  result.estimate = estimate;
  if (Number.isFinite(margin) && Number.isFinite(estimate + margin)) {
    result.lower = Math.max(0, estimate - margin);
    result.upper = maximum === undefined ? estimate + margin : Math.min(maximum, estimate + margin);
  } else {
    result.reason = "The prediction range cannot be calculated for this extreme scenario.";
  }
  return result;
}
