import type {
  PersonaId,
  Severity,
  Trend,
  Assessment,
  AssessmentItem,
  AllQueryResults,
  ThresholdConfig,
  TimeframeInfo,
  ServiceHealthResult,
  HostHealthResult,
  K8sResult,
  SecurityResult,
  DigitalExpResult,
  HeatBucketDetail,
  HeatBucketMetric,
  HeatMetricConfig,
  GlobalSettings,
} from "./types";
import { DEFAULT_THRESHOLDS, CUSTOM_APPS } from "./constants";

export const DEFAULT_HEALTH_SCORE_THRESHOLDS = { yellowMin: 61, greenMin: 81 };

export function healthSeverity(score: number, thresholds = DEFAULT_HEALTH_SCORE_THRESHOLDS): Severity {
  return score >= thresholds.greenMin ? "green" : score >= thresholds.yellowMin ? "yellow" : "red";
}

// ─── Heat / Z-score computation ────────────────────────────────────────────

export function computeHeat(timelines: number[][], include?: (timelineIndex: number, bucketIndex: number) => boolean): number[] {
  const nonEmpty = timelines.map((timeline, index) => ({ timeline, index })).filter(({ timeline }) => timeline.length > 1);
  if (nonEmpty.length === 0) return [];
  // Drop the last bucket — it's always partially filled (incomplete sessions/transactions)
  // and generates false spikes. Mean/std are computed on the trimmed set too so the
  // dropped bucket doesn't skew the baseline.
  const trimmed = nonEmpty.map(({ timeline, index }) => ({ timeline: timeline.slice(0, -1), index }));
  const len = Math.max(...trimmed.map(({ timeline }) => timeline.length));
  return Array.from({ length: len }, (_, i) => {
    let maxZ = 0;
    for (const { timeline: tl, index } of trimmed) {
      if (include && !include(index, i)) continue;
      const mean = tl.reduce((a, b) => a + b, 0) / tl.length;
      const std = Math.max(
        Math.sqrt(tl.reduce((a, b) => a + (b - mean) ** 2, 0) / tl.length),
        0.001
      );
      const v = tl[i] ?? mean;
      maxZ = Math.max(maxZ, (v - mean) / std);
    }
    return Math.max(0, maxZ);
  });
}

// ─── Bucket-level heat detail ──────────────────────────────────────────────

function zToLevel(z: number): HeatBucketDetail["level"] {
  return z >= 2.5 ? "spike" : z >= 1.5 ? "warm" : z >= 0.75 ? "elevated" : "normal";
}

interface MetricDef { label: string; timeline: number[]; isTraffic?: boolean; inverted?: boolean; fmt: (v: number) => string; metricKey?: string; exploreAppPath?: string; timeframe?: { startMs: number; endMs: number } }

function buildBucketDetails(heatScores: number[], metrics: MetricDef[]): HeatBucketDetail[] {
  const valid = metrics.filter((m) => m.timeline.length > 1);
  if (heatScores.length === 0) return [];
  const stats = valid.map(({ timeline }) => {
    const mean = timeline.reduce((a, b) => a + b, 0) / timeline.length;
    const std = Math.max(Math.sqrt(timeline.reduce((a, b) => a + (b - mean) ** 2, 0) / timeline.length), 0.001);
    return { mean, std };
  });
  return heatScores.map((z, i) => ({
    bucketIndex: i,
    zScore: z,
    level: zToLevel(z),
    metrics: valid.map((m, mi): HeatBucketMetric => {
      const value = m.timeline[i] ?? stats[mi].mean;
      const rawZ = m.inverted ? (stats[mi].mean - value) / stats[mi].std : (value - stats[mi].mean) / stats[mi].std;
      const interval = m.timeframe ? (m.timeframe.endMs - m.timeframe.startMs) / m.timeline.length : 0;
      const startMs = m.timeframe ? m.timeframe.startMs + i * interval : 0;
      const bucketRange = m.timeframe && i < m.timeline.length
        ? { from: JSON.stringify(new Date(startMs).toISOString()), to: JSON.stringify(new Date(startMs + interval).toISOString()) }
        : undefined;
      return { label: m.label, value, displayValue: m.fmt(value), zScore: rawZ, isTraffic: m.isTraffic, inverted: m.inverted, metricKey: m.metricKey, exploreAppPath: m.exploreAppPath, bucketRange };
    }),
  }));
}

// ─── Helpers ───────────────────────────────────────────────────────────────

function classify(value: number, redThreshold: number, yellowThreshold: number, higherIsBad = true): Severity {
  if (higherIsBad) {
    if (value >= redThreshold) return "red";
    if (value >= yellowThreshold) return "yellow";
  } else {
    if (value <= redThreshold) return "red";
    if (value <= yellowThreshold) return "yellow";
  }
  return "green";
}

function calcTrend(current: number, previous: number): { trend: Trend; trendPct: number } {
  if (previous === 0 && current === 0) return { trend: "stable", trendPct: 0 };
  if (previous === 0) return { trend: "up", trendPct: 100 };
  const pct = Math.round(((current - previous) / Math.abs(previous)) * 100);
  if (Math.abs(pct) < 5) return { trend: "stable", trendPct: pct };
  return { trend: pct > 0 ? "up" : "down", trendPct: pct };
}

function pct(value: number, digits = 1): string {
  return `${value.toFixed(digits)}%`;
}

function ms(value: number): string {
  if (value >= 1000) return `${(value / 1000).toFixed(1)}s`;
  return `${Math.round(value)}ms`;
}

function trendLabel(trend: Trend, pct: number, higherIsBad = true): string {
  if (trend === "stable") return "stable";
  const dir = pct > 0 ? "up" : "down";
  const bad = higherIsBad ? dir === "up" : dir === "down";
  return `${bad ? "▲" : "▽"} ${Math.abs(pct)}% vs previous period`;
}

// ─── Persona-specific assessment builders ─────────────────────────────────

function assessDeveloper(cur: AllQueryResults, prev: AllQueryResults, t: ThresholdConfig, tf: TimeframeInfo): AssessmentItem[] {
  const items: AssessmentItem[] = [];
  const sh = cur.serviceHealth;
  const psh = prev.serviceHealth;
  const le = cur.logErrors;
  const ple = prev.logErrors;

  if (sh) {
    const sev = classify(sh.errorRatePct, t.errorRateRedPct, t.errorRateYellowPct);
    const trendData = psh ? calcTrend(sh.errorRatePct, psh.errorRatePct) : undefined;
    if (sev !== "green" || (sh.errorRatePct > 0)) {
      items.push({
        severity: sev,
        title: sev === "green" ? "Service Error Rate Normal" : `Service Error Rate ${sev === "red" ? "Critical" : "Elevated"}`,
        detail: `Error rate is ${pct(sh.errorRatePct)} across ${sh.totalRequests.toLocaleString()} requests. ${trendData ? trendLabel(trendData.trend, trendData.trendPct) : ""}.`,
        metricValue: sh.errorRatePct,
        metricUnit: "%",
        previousValue: psh?.errorRatePct,
        ...trendData,
        recommendation: sev === "red"
          ? "Immediately investigate in Services → open traces for failing requests to identify the root cause."
          : sev === "yellow"
          ? "Monitor the error trend in Services. Open Distributed Traces to find impacted operations."
          : "Error rate is within normal range. Continue monitoring.",
        builtinAppPath: "dynatrace.services",
        builtinAppLabel: "Services",
        customApp: sev !== "green" ? { ...CUSTOM_APPS.servicesOverview, tab: "Errors" } : undefined,
      });
    }

    const rtSev = classify(sh.avgRtMs, t.responseTimeRedMs, t.responseTimeYellowMs);
    const rtTrend = psh ? calcTrend(sh.avgRtMs, psh.avgRtMs) : undefined;
    if (rtSev !== "green" || sh.avgRtMs > 100) {
      items.push({
        severity: rtSev,
        title: rtSev === "green" ? "Response Time Healthy" : `Response Time ${rtSev === "red" ? "Degraded" : "Slowdown Detected"}`,
        detail: `Average response time is ${ms(sh.avgRtMs)}. ${rtTrend ? trendLabel(rtTrend.trend, rtTrend.trendPct) : ""}. ${sh.totalRequests.toLocaleString()} requests analyzed.`,
        metricValue: sh.avgRtMs,
        metricUnit: "ms",
        previousValue: psh?.avgRtMs,
        ...rtTrend,
        recommendation: rtSev === "red"
          ? "Open Distributed Traces and filter for slow spans (>2s) to pinpoint bottlenecks."
          : rtSev === "yellow"
          ? "Review response time breakdown in Services. Check for slow database calls or downstream dependencies."
          : "Response times are healthy.",
        builtinAppPath: "dynatrace.distributedtracing",
        builtinAppLabel: "Distributed Traces",
        customApp: rtSev !== "green" ? { ...CUSTOM_APPS.servicesOverview, tab: "Metrics" } : undefined,
      });
    }
  }

  if (le) {
    const logSev = classify(le.totalLogErrors, t.logErrorsRedCount, t.logErrorsYellowCount);
    const logTrend = ple ? calcTrend(le.totalLogErrors, ple.totalLogErrors) : undefined;
    items.push({
      severity: logSev,
      title: logSev === "green" ? "Log Errors in Range" : `${le.totalLogErrors.toLocaleString()} Log Errors Detected`,
      detail: `${le.totalLogErrors.toLocaleString()} ERROR/SEVERE log entries in ${tf.label}. ${logTrend ? trendLabel(logTrend.trend, logTrend.trendPct) : ""}`,
      metricValue: le.totalLogErrors,
      metricUnit: "errors",
      previousValue: ple?.totalLogErrors,
      ...logTrend,
      recommendation: logSev !== "green"
        ? "Open Logs and filter by log.level=ERROR to identify the source. Look for repeated stack traces."
        : "Log error volume is normal.",
      builtinAppPath: "dynatrace.logs",
      builtinAppLabel: "Logs",
    });
  }

  return items;
}

function assessSre(cur: AllQueryResults, prev: AllQueryResults, t: ThresholdConfig, tf: TimeframeInfo): AssessmentItem[] {
  const items: AssessmentItem[] = [];
  const sh = cur.serviceHealth;
  const psh = prev.serviceHealth;
  const le = cur.logErrors;
  const ple = prev.logErrors;
  const hh = cur.hostHealth as HostHealthResult | null;
  const phh = prev.hostHealth as HostHealthResult | null;

  if (sh) {
    const sloProxy = classify(sh.errorRatePct, t.errorRateRedPct, t.errorRateYellowPct);
    const errTrend = psh ? calcTrend(sh.errorRatePct, psh.errorRatePct) : undefined;
    items.push({
      severity: sloProxy,
      title: sloProxy === "green" ? "Service Error Rate — SLO Safe" : `Service Error Rate Threatening SLO Budget`,
      detail: `Error rate ${pct(sh.errorRatePct)} across ${sh.totalRequests.toLocaleString()} requests. ${errTrend ? trendLabel(errTrend.trend, errTrend.trendPct) : ""} Sustained errors burn down SLO error budgets.`,
      metricValue: sh.errorRatePct,
      metricUnit: "%",
      previousValue: psh?.errorRatePct,
      ...errTrend,
      recommendation: sloProxy !== "green"
        ? "Open SLOs to inspect error budget burn rate. Cross-reference with Services to identify failing operations."
        : "Error rates are within healthy range. Review SLOs to confirm budget consumption.",
      builtinAppPath: "dynatrace.service.level.objectives",
      builtinAppLabel: "SLOs",
      customApp: sloProxy !== "green" ? { ...CUSTOM_APPS.servicesOverview, tab: "Errors" } : undefined,
    });

    const rtSev = classify(sh.avgRtMs, t.responseTimeRedMs, t.responseTimeYellowMs);
    const rtTrend = psh ? calcTrend(sh.avgRtMs, psh.avgRtMs) : undefined;
    items.push({
      severity: rtSev,
      title: rtSev === "green" ? `Response Time Healthy — ${ms(sh.avgRtMs)}` : `Response Time Degraded — ${ms(sh.avgRtMs)}`,
      detail: `Avg response time ${ms(sh.avgRtMs)} over ${tf.label}. ${rtTrend ? trendLabel(rtTrend.trend, rtTrend.trendPct) : ""} ${sh.totalRequests.toLocaleString()} total requests.`,
      metricValue: sh.avgRtMs,
      metricUnit: "ms",
      previousValue: psh?.avgRtMs,
      ...rtTrend,
      recommendation: rtSev !== "green"
        ? "Open Distributed Traces and filter for slow spans. Identify which services or operations are degraded."
        : "Response times are healthy.",
      builtinAppPath: "dynatrace.distributedtracing",
      builtinAppLabel: "Distributed Traces",
    });
  }

  if (le) {
    const logSev = classify(le.totalLogErrors, t.logErrorsRedCount, t.logErrorsYellowCount);
    const logTrend = ple ? calcTrend(le.totalLogErrors, ple.totalLogErrors) : undefined;
    items.push({
      severity: logSev,
      title: logSev === "green" ? "Log Error Volume Normal" : `${le.totalLogErrors.toLocaleString()} Log Errors — Investigate`,
      detail: `${le.totalLogErrors.toLocaleString()} ERROR/FATAL log entries in ${tf.label}. ${logTrend ? trendLabel(logTrend.trend, logTrend.trendPct) : ""}`,
      metricValue: le.totalLogErrors,
      metricUnit: "errors",
      previousValue: ple?.totalLogErrors,
      ...logTrend,
      recommendation: logSev !== "green"
        ? "Open Logs and filter by status=ERROR. Look for repeated stack traces or high-volume error sources."
        : "Log error volume is within normal range.",
      builtinAppPath: "dynatrace.logs",
      builtinAppLabel: "Logs",
    });
  }

  if (hh && hh.totalHosts > 0) {
    const cpuSev = classify(hh.avgCpuPct, t.cpuRedPct, t.cpuYellowPct);
    const cpuTrend = phh ? calcTrend(hh.avgCpuPct, phh.avgCpuPct) : undefined;
    items.push({
      severity: cpuSev,
      title: cpuSev === "green" ? `Infrastructure Healthy — ${pct(hh.avgCpuPct)} avg CPU` : `${hh.highCpuHosts} Host${hh.highCpuHosts !== 1 ? "s" : ""} CPU Saturated`,
      detail: `Avg CPU ${pct(hh.avgCpuPct)}, avg mem ${pct(hh.avgMemPct)} across ${hh.totalHosts} hosts. ${hh.highCpuHosts} hosts above ${t.cpuRedPct}% CPU threshold. ${cpuTrend ? trendLabel(cpuTrend.trend, cpuTrend.trendPct) : ""}`,
      metricValue: hh.avgCpuPct,
      metricUnit: "%",
      previousValue: phh?.avgCpuPct,
      ...cpuTrend,
      recommendation: cpuSev !== "green"
        ? "Open Infrastructure & Operations, filter by CPU usage. Correlate high-CPU hosts with service response time degradation."
        : "Host infrastructure is healthy.",
      builtinAppPath: "dynatrace.infraops",
      builtinAppLabel: "Infrastructure & Operations",
    });
  }

  return items;
}

function assessPlatform(cur: AllQueryResults, prev: AllQueryResults, t: ThresholdConfig, _tf: TimeframeInfo): AssessmentItem[] {
  const items: AssessmentItem[] = [];
  const hh = cur.hostHealth as HostHealthResult | null;
  const phh = prev.hostHealth as HostHealthResult | null;
  const k8s = cur.k8s as K8sResult | null;
  const pk8s = prev.k8s as K8sResult | null;

  if (hh && hh.totalHosts > 0) {
    const cpuSev = classify(hh.avgCpuPct, t.cpuRedPct, t.cpuYellowPct);
    const memSev = classify(hh.avgMemPct, t.memRedPct, t.memYellowPct);
    const cpuTrend = phh ? calcTrend(hh.avgCpuPct, phh.avgCpuPct) : undefined;
    items.push({
      severity: cpuSev,
      title: cpuSev === "green" ? "Host CPU Healthy" : `${hh.highCpuHosts} Host${hh.highCpuHosts !== 1 ? "s" : ""} CPU Critical`,
      detail: `Avg CPU ${pct(hh.avgCpuPct)} across ${hh.totalHosts} hosts. ${hh.highCpuHosts} above ${t.cpuRedPct}% threshold. ${cpuTrend ? trendLabel(cpuTrend.trend, cpuTrend.trendPct) : ""}`,
      metricValue: hh.avgCpuPct,
      metricUnit: "%",
      previousValue: phh?.avgCpuPct,
      ...cpuTrend,
      recommendation: cpuSev !== "green"
        ? "Open Hosts in Infrastructure & Operations, filter by CPU usage and drill into the top consumers."
        : "CPU utilization is healthy across your host fleet.",
      builtinAppPath: "dynatrace.infraops",
      builtinAppLabel: "Infrastructure & Operations",
    });

    const memTrend = phh ? calcTrend(hh.avgMemPct, phh.avgMemPct) : undefined;
    items.push({
      severity: memSev,
      title: memSev === "green" ? "Host Memory Healthy" : `${hh.highMemHosts} Host${hh.highMemHosts !== 1 ? "s" : ""} Memory Critical`,
      detail: `Avg memory ${pct(hh.avgMemPct)} across ${hh.totalHosts} hosts. ${hh.highMemHosts} above ${t.memRedPct}% threshold. ${memTrend ? trendLabel(memTrend.trend, memTrend.trendPct) : ""}`,
      metricValue: hh.avgMemPct,
      metricUnit: "%",
      previousValue: phh?.avgMemPct,
      ...memTrend,
      recommendation: memSev !== "green"
        ? "Check memory-heavy processes via Hosts app. Consider right-sizing or adding capacity."
        : "Memory usage is healthy.",
      builtinAppPath: "dynatrace.infraops",
      builtinAppLabel: "Hosts",
    });
  }

  if (k8s) {
    const restartSev = classify(k8s.totalPodRestarts, t.podRestartsRed, t.podRestartsYellow);
    const restartTrend = pk8s ? calcTrend(k8s.totalPodRestarts, pk8s.totalPodRestarts) : undefined;
    items.push({
      severity: restartSev,
      title: restartSev === "green" ? "Kubernetes Pods Stable" : `${k8s.totalPodRestarts} Pod Restarts Detected`,
      detail: `${k8s.totalPodRestarts} pod restarts. ${k8s.totalNotReadyPods > 0 ? `${k8s.totalNotReadyPods} pods not ready.` : "All pods reporting ready."} ${restartTrend ? trendLabel(restartTrend.trend, restartTrend.trendPct) : ""}`,
      metricValue: k8s.totalPodRestarts,
      metricUnit: "restarts",
      previousValue: pk8s?.totalPodRestarts,
      ...restartTrend,
      recommendation: restartSev !== "green"
        ? "Open Kubernetes app, filter for CrashLoopBackOff or OOMKilled pods. Check resource limits and logs."
        : "Pod stability is healthy.",
      builtinAppPath: "dynatrace.kubernetes",
      builtinAppLabel: "Kubernetes",
    });
  }

  return items;
}

function assessSecurity(cur: AllQueryResults, prev: AllQueryResults, t: ThresholdConfig, _tf: TimeframeInfo): AssessmentItem[] {
  const items: AssessmentItem[] = [];
  const sec = cur.security as SecurityResult | null;
  const psec = prev.security as SecurityResult | null;

  if (sec) {
    const vulnSev = sec.criticalVulns >= t.vulnCriticalRed
      ? "red"
      : sec.highVulns >= t.vulnHighRed
      ? "red"
      : sec.highVulns >= t.vulnHighYellow
      ? "yellow"
      : "green";

    const vulnTrend = psec ? calcTrend(sec.criticalVulns + sec.highVulns, psec.criticalVulns + psec.highVulns) : undefined;
    items.push({
      severity: vulnSev,
      title: vulnSev === "green" ? "No Critical Vulnerabilities" : `${sec.criticalVulns} Critical, ${sec.highVulns} High Vulnerabilities Open`,
      detail: `${sec.criticalVulns} critical, ${sec.highVulns} high, ${sec.mediumVulns} medium open vulnerabilities. ${vulnTrend ? trendLabel(vulnTrend.trend, vulnTrend.trendPct) : ""}`,
      metricValue: sec.criticalVulns,
      metricUnit: "critical vulns",
      previousValue: psec?.criticalVulns,
      ...vulnTrend,
      recommendation: vulnSev === "red"
        ? "Open Vulnerabilities app immediately. Prioritize critical CVEs and apply patches or apply runtime protection."
        : vulnSev === "yellow"
        ? "Review high-severity vulnerabilities in Application Security. Check exploitability scores."
        : "No critical vulnerabilities open. Continue regular scanning.",
      builtinAppPath: "dynatrace.security.vulnerabilities",
      builtinAppLabel: "Vulnerabilities",
    });

    const attackSev = classify(sec.totalAttacks, t.attacksRed, t.attacksYellow + 1);
    const exploitSev = sec.exploitedAttacks > 0 ? "red" : attackSev;
    const attackTrend = psec ? calcTrend(sec.totalAttacks, psec.totalAttacks) : undefined;
    if (sec.totalAttacks > 0 || exploitSev !== "green") {
      items.push({
        severity: exploitSev,
        title: sec.exploitedAttacks > 0 ? `${sec.exploitedAttacks} Exploited Attack${sec.exploitedAttacks !== 1 ? "s" : ""} — Immediate Action` : `${sec.totalAttacks} Attack${sec.totalAttacks !== 1 ? "s" : ""} Detected`,
        detail: `${sec.totalAttacks} attacks detected: ${sec.exploitedAttacks} exploited. ${attackTrend ? trendLabel(attackTrend.trend, attackTrend.trendPct) : ""}`,
        metricValue: sec.totalAttacks,
        metricUnit: "attacks",
        previousValue: psec?.totalAttacks,
        ...attackTrend,
        recommendation: sec.exploitedAttacks > 0
          ? "URGENT: Open Attacks app. Isolate affected services. Escalate to security team immediately."
          : "Review attack patterns in Attacks app. Verify blocking rules are active.",
        builtinAppPath: "dynatrace.security.attacks",
        builtinAppLabel: "Attacks",
      });
    }
  }

  return items;
}

function assessDba(cur: AllQueryResults, prev: AllQueryResults, t: ThresholdConfig, _tf: TimeframeInfo): AssessmentItem[] {
  const items: AssessmentItem[] = [];
  const db = cur.database;
  const pdb = prev.database;
  const le = cur.logErrors;
  const ple = prev.logErrors;

  if (db && db.avgRtMs > 0) {
    const rtSev = classify(db.avgRtMs, t.dbRtRedMs, t.dbRtYellowMs);
    const rtTrend = pdb ? calcTrend(db.avgRtMs, pdb.avgRtMs) : undefined;
    items.push({
      severity: rtSev,
      title: rtSev === "green" ? "Database Response Time Healthy" : `Database Response Time ${rtSev === "red" ? "Critical" : "Elevated"}`,
      detail: `Average database response time ${ms(db.avgRtMs)}. ${db.totalErrors.toLocaleString()} database errors. ${rtTrend ? trendLabel(rtTrend.trend, rtTrend.trendPct) : ""}`,
      metricValue: db.avgRtMs,
      metricUnit: "ms",
      previousValue: pdb?.avgRtMs,
      ...rtTrend,
      recommendation: rtSev !== "green"
        ? "Open Databases app to identify slow queries. Use Distributed Traces to find the originating service calls."
        : "Database response times are within acceptable range.",
      builtinAppPath: "dynatrace.database.overview",
      builtinAppLabel: "Databases",
    });
  }

  if (le) {
    const logSev = classify(le.totalLogErrors, t.logErrorsRedCount, t.logErrorsYellowCount);
    const logTrend = ple ? calcTrend(le.totalLogErrors, ple.totalLogErrors) : undefined;
    if (le.totalLogErrors > 0) {
      items.push({
        severity: logSev,
        title: `${le.totalLogErrors.toLocaleString()} Log Errors — Check for DB Messages`,
        detail: `${le.totalLogErrors.toLocaleString()} error-level log entries. Filter by database host or connection pool errors. ${logTrend ? trendLabel(logTrend.trend, logTrend.trendPct) : ""}`,
        metricValue: le.totalLogErrors,
        metricUnit: "errors",
        previousValue: ple?.totalLogErrors,
        ...logTrend,
        recommendation: "Open Logs and filter by service name or host name of your database instances.",
        builtinAppPath: "dynatrace.logs",
        builtinAppLabel: "Logs",
      });
    }
  }

  return items;
}

function assessNetwork(cur: AllQueryResults, prev: AllQueryResults, t: ThresholdConfig, _tf: TimeframeInfo): AssessmentItem[] {
  const items: AssessmentItem[] = [];
  const net = cur.network;
  const pnet = prev.network;

  if (net) {
    const errSev = classify(net.totalNetErrors, t.networkErrorsRed, t.networkErrorsYellow);
    const errTrend = pnet ? calcTrend(net.totalNetErrors, pnet.totalNetErrors) : undefined;
    items.push({
      severity: errSev,
      title: errSev === "green" ? "Network Errors Nominal" : `${net.totalNetErrors.toLocaleString()} Network Errors`,
      detail: `${net.totalNetErrors.toLocaleString()} network errors detected. ${net.connectivityEvents} connectivity events. ${errTrend ? trendLabel(errTrend.trend, errTrend.trendPct) : ""}`,
      metricValue: net.totalNetErrors,
      metricUnit: "errors",
      previousValue: pnet?.totalNetErrors,
      ...errTrend,
      recommendation: errSev !== "green"
        ? "Open Network Monitoring to identify affected hosts and traffic patterns. Check Smartscape for topology context."
        : "Network error rates are nominal.",
      builtinAppPath: "dynatrace.infraops",
      builtinAppLabel: "Infrastructure & Operations",
    });

    const connSev = classify(net.connectivityEvents, t.networkErrorsYellow, 1);
    if (net.connectivityEvents > 0) {
      items.push({
        severity: connSev,
        title: `${net.connectivityEvents} Connectivity Event${net.connectivityEvents !== 1 ? "s" : ""}`,
        detail: `${net.connectivityEvents} connectivity issues detected. Review network topology for affected segments.`,
        metricValue: net.connectivityEvents,
        metricUnit: "events",
        recommendation: "Open Smartscape to visualize affected connections and identify isolated services.",
        builtinAppPath: "dynatrace.infraops",
        builtinAppLabel: "Infrastructure & Operations",
      });
    }
  }

  return items;
}

function assessDigital(cur: AllQueryResults, prev: AllQueryResults, t: ThresholdConfig, _tf: TimeframeInfo): AssessmentItem[] {
  const items: AssessmentItem[] = [];
  const dx = cur.digitalExp as DigitalExpResult | null;
  const pdx = prev.digitalExp as DigitalExpResult | null;

  if (dx) {
    if (dx.totalSessions > 0) {
      const errSev = classify(dx.sessionErrorRatePct, t.sessionErrorRateRedPct, t.sessionErrorRateYellowPct);
      const errTrend = pdx ? calcTrend(dx.sessionErrorRatePct, pdx.sessionErrorRatePct) : undefined;
      items.push({
        severity: errSev,
        title: errSev === "green" ? `Error Rate Normal — ${pct(dx.sessionErrorRatePct)}` : `Error Rate Elevated — ${pct(dx.sessionErrorRatePct)}`,
        detail: `${pct(dx.sessionErrorRatePct)} error rate across ${dx.totalSessions.toLocaleString()} sessions (${dx.totalErrors.toLocaleString()} error events). ${errTrend ? trendLabel(errTrend.trend, errTrend.trendPct) : ""}`,
        metricValue: dx.sessionErrorRatePct,
        metricUnit: "%",
        previousValue: pdx?.sessionErrorRatePct,
        ...errTrend,
        recommendation: errSev !== "green"
          ? "Open Session Replay to investigate error sessions. Drill into User Journey → Errors tab for impacted funnels."
          : "Session error rate is healthy.",
        builtinAppPath: "dynatrace.experience.vitals",
        builtinAppLabel: "Session Replay",
        customApp: errSev !== "green" ? { ...CUSTOM_APPS.userJourney, tab: "Errors" } : undefined,
      });
    }

    if (dx.avgDurationMs > 0) {
      const durSev = classify(dx.avgDurationMs, 5000, 3000);
      const durTrend = pdx ? calcTrend(dx.avgDurationMs, pdx.avgDurationMs) : undefined;
      items.push({
        severity: durSev,
        title: durSev === "green" ? `Avg Duration Healthy — ${ms(dx.avgDurationMs)}` : `Avg Duration Elevated — ${ms(dx.avgDurationMs)}`,
        detail: `Average user action duration ${ms(dx.avgDurationMs)} (Apdex T=3s: good <3s, tolerable <12s). ${durTrend ? trendLabel(durTrend.trend, durTrend.trendPct) : ""}`,
        metricValue: dx.avgDurationMs,
        metricUnit: "ms",
        previousValue: pdx?.avgDurationMs,
        ...durTrend,
        recommendation: durSev !== "green"
          ? "Open User Journey to identify slow pages and actions. Check for slow backend calls in Distributed Traces."
          : "Average user interaction duration is within healthy range.",
        builtinAppPath: "dynatrace.experience.vitals",
        builtinAppLabel: "Digital Experience",
        customApp: { ...CUSTOM_APPS.userJourney, tab: "Performance" },
      });
    }

    if (dx.avgTtfbMs > 0) {
      const ttfbSev = classify(dx.avgTtfbMs, 1800, 800);
      const ttfbTrend = pdx ? calcTrend(dx.avgTtfbMs, pdx.avgTtfbMs) : undefined;
      items.push({
        severity: ttfbSev,
        title: ttfbSev === "green" ? `TTFB Healthy — ${ms(dx.avgTtfbMs)}` : `TTFB Slow — ${ms(dx.avgTtfbMs)}`,
        detail: `Time to First Byte avg ${ms(dx.avgTtfbMs)} (good <800ms, needs improvement <1.8s). ${ttfbTrend ? trendLabel(ttfbTrend.trend, ttfbTrend.trendPct) : ""}`,
        metricValue: dx.avgTtfbMs,
        metricUnit: "ms",
        previousValue: pdx?.avgTtfbMs,
        ...ttfbTrend,
        recommendation: ttfbSev !== "green"
          ? "Slow TTFB indicates backend or network latency. Open Services to check response times on the first-mile server."
          : "TTFB is in the good range.",
        builtinAppPath: "dynatrace.services",
        builtinAppLabel: "Services",
      });
    }

    if (dx.avgFcpMs > 0) {
      const fcpSev = classify(dx.avgFcpMs, 3000, 1800);
      const fcpTrend = pdx ? calcTrend(dx.avgFcpMs, pdx.avgFcpMs) : undefined;
      items.push({
        severity: fcpSev,
        title: fcpSev === "green" ? `FCP Healthy — ${ms(dx.avgFcpMs)}` : `FCP Slow — ${ms(dx.avgFcpMs)}`,
        detail: `First Contentful Paint avg ${ms(dx.avgFcpMs)} (good <1.8s, needs improvement <3s). ${fcpTrend ? trendLabel(fcpTrend.trend, fcpTrend.trendPct) : ""}`,
        metricValue: dx.avgFcpMs,
        metricUnit: "ms",
        previousValue: pdx?.avgFcpMs,
        ...fcpTrend,
        recommendation: fcpSev !== "green"
          ? "Check for render-blocking scripts and stylesheets. Use Waterfall view in Digital Experience."
          : "First Contentful Paint is in the good range.",
        builtinAppPath: "dynatrace.experience.vitals",
        builtinAppLabel: "Digital Experience",
        customApp: { ...CUSTOM_APPS.userJourney, tab: "Web Vitals" },
      });
    }

    if (dx.avgLcpMs > 0) {
      const lcpSev = classify(dx.avgLcpMs, t.lcpRedMs, t.lcpYellowMs);
      const lcpTrend = pdx ? calcTrend(dx.avgLcpMs, pdx.avgLcpMs) : undefined;
      items.push({
        severity: lcpSev,
        title: lcpSev === "green" ? `LCP Healthy — ${ms(dx.avgLcpMs)}` : `LCP Degraded — ${ms(dx.avgLcpMs)}`,
        detail: `Largest Contentful Paint avg ${ms(dx.avgLcpMs)} (good <2.5s, needs improvement <4s). ${lcpTrend ? trendLabel(lcpTrend.trend, lcpTrend.trendPct) : ""}`,
        metricValue: dx.avgLcpMs,
        metricUnit: "ms",
        previousValue: pdx?.avgLcpMs,
        ...lcpTrend,
        recommendation: lcpSev !== "green"
          ? "Open User Journey → Web Vitals tab. Check render-blocking resources and server response times."
          : "LCP is in the good range.",
        builtinAppPath: "dynatrace.experience.vitals",
        builtinAppLabel: "Digital Experience",
        customApp: { ...CUSTOM_APPS.userJourney, tab: "Web Vitals" },
      });
    }

    if (dx.syntheticFailures > 0) {
      items.push({
        severity: "red",
        title: `${dx.syntheticFailures} Synthetic Monitor Failure${dx.syntheticFailures !== 1 ? "s" : ""}`,
        detail: `${dx.syntheticFailures} synthetic test${dx.syntheticFailures !== 1 ? "s" : ""} failed. This may indicate availability issues from external viewpoints.`,
        metricValue: dx.syntheticFailures,
        metricUnit: "failures",
        recommendation: "Open Synthetic Monitoring to see which tests failed and from which locations. Compare with real user data.",
        builtinAppPath: "dynatrace.synthetic",
        builtinAppLabel: "Synthetic Monitoring",
      });
    }
  }

  return items;
}

function assessDevops(cur: AllQueryResults, prev: AllQueryResults, t: ThresholdConfig, _tf: TimeframeInfo): AssessmentItem[] {
  const items: AssessmentItem[] = [];
  const dep = cur.deployments;
  const pdep = prev.deployments;
  const sh = cur.serviceHealth;
  const psh = prev.serviceHealth;

  if (dep) {
    const failSev = classify(dep.workflowFailures, t.deploymentFailuresRed, t.deploymentFailuresYellow);
    const failTrend = pdep ? calcTrend(dep.workflowFailures, pdep.workflowFailures) : undefined;
    items.push({
      severity: dep.totalDeployments === 0 && dep.workflowFailures === 0 ? "green" : failSev,
      title: failSev === "green"
        ? `${dep.totalDeployments} Deployment${dep.totalDeployments !== 1 ? "s" : ""} — No Failures`
        : `${dep.workflowFailures} Workflow Failure${dep.workflowFailures !== 1 ? "s" : ""}`,
      detail: `${dep.totalDeployments} deployment events. ${dep.workflowFailures} workflow failures. ${failTrend ? trendLabel(failTrend.trend, failTrend.trendPct) : ""}`,
      metricValue: dep.workflowFailures,
      metricUnit: "failures",
      previousValue: pdep?.workflowFailures,
      ...failTrend,
      recommendation: failSev !== "green"
        ? "Open Workflows to inspect failed executions. Check triggered conditions and action logs."
        : dep.totalDeployments > 0
        ? "Recent deployments completed successfully. Open Releases to verify post-deploy metrics."
        : "No deployments in this period. This may be expected.",
      builtinAppPath: failSev !== "green" ? "dynatrace.automations" : "dynatrace.site.reliability.guardian",
      builtinAppLabel: failSev !== "green" ? "Workflows" : "Releases",
    });
  }

  if (sh) {
    const errSev = classify(sh.errorRatePct, t.errorRateRedPct, t.errorRateYellowPct);
    const errTrend = psh ? calcTrend(sh.errorRatePct, psh.errorRatePct) : undefined;
    if (errSev !== "green" && dep && dep.totalDeployments > 0) {
      items.push({
        severity: errSev,
        title: "Service Errors May Be Deployment-Related",
        detail: `${dep.totalDeployments} recent deployment${dep.totalDeployments !== 1 ? "s" : ""} coincide with ${pct(sh.errorRatePct)} service error rate. ${errTrend ? trendLabel(errTrend.trend, errTrend.trendPct) : ""}`,
        metricValue: sh.errorRatePct,
        metricUnit: "%",
        previousValue: psh?.errorRatePct,
        ...errTrend,
        recommendation: "Cross-reference deployment timestamps with error spikes in Services Overview. Consider rollback if errors persist.",
        builtinAppPath: "dynatrace.site.reliability.guardian",
        builtinAppLabel: "Releases",
        customApp: { ...CUSTOM_APPS.servicesOverview, tab: "Errors" },
      });
    }
  }

  return items;
}

// ─── Green item generators ─────────────────────────────────────────────────

function buildGreenItems(items: AssessmentItem[], cur: AllQueryResults): AssessmentItem[] {
  const greenItems: AssessmentItem[] = [];
  const allSevere = items.filter((i) => i.severity !== "green");

  const sh = cur.serviceHealth;
  if (sh && sh.totalRequests > 0 && !allSevere.find((i) => i.title.includes("Error Rate") || i.title.includes("Response"))) {
    greenItems.push({
      severity: "green",
      title: "Services Healthy",
      detail: `Error rate ${pct(sh.errorRatePct)}, avg response time ${ms(sh.avgRtMs)} across ${sh.totalRequests.toLocaleString()} requests.`,
      recommendation: "No action required. Consider setting up SLOs for these metrics.",
    });
  }
  const hh = cur.hostHealth;
  if (hh && hh.totalHosts > 0 && !allSevere.find((i) => i.title.includes("CPU") || i.title.includes("Memory") || i.title.includes("Infrastructure"))) {
    greenItems.push({
      severity: "green",
      title: `${hh.totalHosts} Hosts Healthy`,
      detail: `Avg CPU ${pct(hh.avgCpuPct)}, avg memory ${pct(hh.avgMemPct)} across all hosts.`,
      recommendation: "Host resources are healthy. No action needed.",
    });
  }

  return greenItems;
}

// ─── Narrative generator ───────────────────────────────────────────────────

function buildNarrative(
  items: AssessmentItem[],
  persona: PersonaId,
  tf: TimeframeInfo,
  cur: AllQueryResults,
  prev: AllQueryResults
): string {
  const reds = items.filter((i) => i.severity === "red");
  const yellows = items.filter((i) => i.severity === "yellow");
  const greens = items.filter((i) => i.severity === "green");

  const sh = cur.serviceHealth;
  const psh = prev.serviceHealth;

  if (reds.length === 0 && yellows.length === 0) {
    const reqNote = sh && sh.totalRequests > 0
      ? ` ${sh.totalRequests.toLocaleString()} requests processed with ${sh.errorRatePct < 0.1 ? "near-zero" : pct(sh.errorRatePct)} error rate.`
      : "";
    const greenNote = greens.length > 0 ? ` ${greens.length} metric${greens.length !== 1 ? "s" : ""} confirmed healthy.` : "";
    return `All systems are operating within expected thresholds for the ${persona} persona during ${tf.label}.${reqNote}${greenNote} No immediate action required — continue monitoring for early signals.`;
  }

  const parts: string[] = [];

  // Opening context sentence
  const totalIssues = reds.length + yellows.length;
  if (reds.length > 0 && yellows.length > 0) {
    parts.push(`${tf.label} shows ${reds.length} critical issue${reds.length !== 1 ? "s" : ""} and ${yellows.length} warning${yellows.length !== 1 ? "s" : ""} for the ${persona} persona.`);
  } else if (reds.length > 0) {
    parts.push(`${reds.length} critical issue${reds.length !== 1 ? "s" : ""} detected during ${tf.label} that require${reds.length === 1 ? "s" : ""} immediate attention.`);
  } else {
    parts.push(`${yellows.length} area${yellows.length !== 1 ? "s" : ""} flagged for monitoring during ${tf.label}.`);
  }

  // Critical items — title already includes the metric value for custom heat items, so don't repeat it
  reds.slice(0, 3).forEach((r) => {
    const hasTrend = r.trendPct != null && Math.abs(r.trendPct) >= 5;
    const trendClause = hasTrend
      ? ` — ${Math.abs(r.trendPct!)}% ${r.trend === "up" ? "worse" : "better"} than ${tf.prevLabel}`
      : "";
    const recClause = r.recommendation ? ` ${r.recommendation}` : "";
    parts.push(`${r.title}${trendClause}.${recClause}`);
  });

  // Warning items
  if (yellows.length > 0) {
    const yellowTitles = yellows.slice(0, 2).map((y) => {
      const hasTrend = y.trendPct != null && Math.abs(y.trendPct) >= 5;
      return y.title + (hasTrend ? ` (${Math.abs(y.trendPct!)}% ${y.trend === "up" ? "↑" : "↓"} vs ${tf.prevLabel})` : "");
    });
    parts.push(`Also watching: ${yellowTitles.join("; ")}.`);
  }

  // Traffic context
  if (sh && psh && sh.totalRequests > 0) {
    const reqChange = Math.round(((sh.totalRequests - psh.totalRequests) / Math.max(1, psh.totalRequests)) * 100);
    if (Math.abs(reqChange) >= 15) {
      parts.push(`Note: request volume is ${reqChange > 0 ? "up" : "down"} ${Math.abs(reqChange)}% vs ${tf.prevLabel} (${sh.totalRequests.toLocaleString()} total) — factor this into your analysis.`);
    }
  }

  return parts.join(" ");
}

// ─── Assessment from hotness bucket data ───────────────────────────────────

function assessFromBucketDetails(
  bucketDetails: HeatBucketDetail[],
  metricConfigs: HeatMetricConfig[]
): AssessmentItem[] {
  if (bucketDetails.length === 0) return [];
  const items: AssessmentItem[] = [];

  for (const cfg of metricConfigs) {
    if (cfg.isTraffic) continue;

    const values: number[] = [];
    for (const bd of bucketDetails) {
      const m = bd.metrics.find((m) => m.label === cfg.label);
      if (m !== undefined) values.push(m.value);
    }
    if (values.length === 0) continue;

    const avg = values.reduce((a, b) => a + b, 0) / values.length;
    const warn = cfg.warningThreshold;
    const crit = cfg.criticalThreshold;
    const hasThresholds = warn !== undefined || crit !== undefined;

    // Inverted metrics (e.g. Apdex, conversion rate): warningThreshold > criticalThreshold means
    // higher values are better — compare with <= instead of >=.
    const inverted = warn !== undefined && crit !== undefined && warn > crit;
    let severity: Severity = "green";
    if (hasThresholds) {
      if (inverted) {
        if (crit !== undefined && avg <= crit) severity = "red";
        else if (warn !== undefined && avg <= warn) severity = "yellow";
      } else {
        if (crit !== undefined && avg >= crit) severity = "red";
        else if (warn !== undefined && avg >= warn) severity = "yellow";
      }
    }

    const halfIdx = Math.floor(values.length / 2);
    const firstHalfAvg = halfIdx > 0 ? values.slice(0, halfIdx).reduce((a, b) => a + b, 0) / halfIdx : avg;
    const secondHalfAvg = (values.length - halfIdx) > 0 ? values.slice(halfIdx).reduce((a, b) => a + b, 0) / (values.length - halfIdx) : avg;
    const recovering = severity !== "red" && crit !== undefined && (inverted ? firstHalfAvg <= crit && secondHalfAvg > crit : firstHalfAvg >= crit && secondHalfAvg < crit);
    // Intra-window trend: compare second half of buckets to first half
    const trendData = halfIdx >= 2 && (values.length - halfIdx) >= 2 ? calcTrend(secondHalfAvg, firstHalfAvg) : undefined;

    const suffix = cfg.displaySuffix ?? (
      cfg.displayUnit === "pct" ? "%" :
      (cfg.displayUnit === "ms" || cfg.displayUnit === "ns->ms" || cfg.displayUnit === "µs->ms") ? "ms" : ""
    );
    const displayValue = suffix === "ms"
      ? (avg >= 1000 ? `${(avg / 1000).toFixed(1)}s` : `${Math.round(avg)}ms`)
      : suffix === "%"
        ? `${avg.toFixed(1)}%`
        : avg % 1 === 0 ? `${Math.round(avg).toLocaleString()}` : `${avg.toFixed(1)}${suffix ? ` ${suffix}` : ""}`;

    const label = cfg.label;
    const title = severity === "red"
      ? `${label} Critical — ${displayValue}`
      : severity === "yellow"
        ? `${label} Elevated — ${displayValue}`
        : `${label} Normal — ${displayValue}`;

    const item: AssessmentItem = {
      severity,
      title,
      detail: `Average ${label} over the selected timeframe was ${displayValue}.`,
      metricValue: avg,
      metricUnit: suffix,
      previousValue: halfIdx >= 2 ? firstHalfAvg : undefined,
      ...trendData,
      metricLabel: cfg.label,
      needsThreshold: !hasThresholds,
      recovering,
      recommendation: severity === "red"
        ? `${label} exceeded the critical threshold. Investigate recent activity in the environment.`
        : severity === "yellow"
          ? `${label} exceeded the warning threshold. Monitor closely for further elevation.`
          : hasThresholds
            ? `${label} is within the expected range.`
            : `${label} has no thresholds configured. Tap ✎ to set Warning/Critical values inline.`,
    };
    if (cfg.exploreAppPath) {
      item.builtinAppPath = cfg.exploreAppPath;
      item.builtinAppLabel = label;
    }
    items.push(item);
  }

  return items;
}

// ─── Main entry point ──────────────────────────────────────────────────────

export type CustomHeatMetric = MetricDef;

export function computeAssessment(
  cur: AllQueryResults,
  prev: AllQueryResults,
  persona: PersonaId,
  partialThresholds: Partial<ThresholdConfig>,
  tf: TimeframeInfo,
  customMetrics?: CustomHeatMetric[],
  heatMetricConfigs?: HeatMetricConfig[],
  healthScoreThresholds?: GlobalSettings["healthScoreThresholds"]
): Assessment {
  const t: ThresholdConfig = { ...DEFAULT_THRESHOLDS, ...partialThresholds };

  // ─── Heat scores + per-bucket detail ──────────────────────────────────────
  // Computed first so assessFromBucketDetails can use bucketDetails for assessment.
  const sh = cur.serviceHealth;
  const db = cur.database;
  const dtl = cur.digitalTimelapse;
  const ptl = cur.platformTimeline;
  let heatScores: number[] = [];
  let bucketDetails: HeatBucketDetail[] = [];

  const fmtMs2 = (v: number) => {
    if (v >= 1000) return `${(v / 1000).toFixed(1)}s`;
    if (v >= 10) return `${Math.round(v)}ms`;
    if (v > 0) return `${v.toFixed(2)}ms`;
    return "0ms";
  };
  const fmtPct2 = (v: number) => `${v.toFixed(2)}%`;
  const fmtInt = (v: number) => Math.round(v).toLocaleString();

  switch (persona) {
    case "developer":
    case "sre":
    case "devops": {
      if (sh) {
        const heatTls: number[][] = [];
        if (sh.errorTimeline.length > 1) heatTls.push(sh.errorTimeline);
        if (persona !== "sre" && sh.rtTimeline.length > 1) heatTls.push(sh.rtTimeline);
        if (heatTls.length > 0) {
          heatScores = computeHeat(heatTls);
          const hasReqData = sh.requestTimeline.length > 1 && sh.requestTimeline.some((v) => v > 0);
          const defs: MetricDef[] = [];
          if (hasReqData) {
            defs.push({ label: "Requests", timeline: sh.requestTimeline, isTraffic: true, fmt: fmtInt, metricKey: "dt.service.request.count" });
            const errRateTl = sh.requestTimeline.map((req, i) => req > 0 ? ((sh.errorTimeline[i] ?? 0) / req) * 100 : 0);
            defs.push({ label: "Error Rate", timeline: errRateTl, fmt: fmtPct2, metricKey: "dt.service.request.failure_rate" });
          } else {
            defs.push({ label: "Error Count", timeline: sh.errorTimeline, fmt: fmtInt, metricKey: "dt.service.request.failure_count" });
          }
          if (persona !== "sre" && sh.rtTimeline.length > 1) {
            defs.push({ label: "Response Time", timeline: sh.rtTimeline, fmt: fmtMs2, metricKey: "dt.service.response.time" });
          }
          bucketDetails = buildBucketDetails(heatScores, defs);
        }
      }
      break;
    }
    case "dba":
      if (db) {
        heatScores = computeHeat([db.rtTimeline]);
        bucketDetails = buildBucketDetails(heatScores, [
          { label: "DB Response Time", timeline: db.rtTimeline, fmt: fmtMs2, metricKey: "dt.service.request.response_time" },
        ]);
      }
      break;
    case "security": {
      const atl = cur.securityTimelapse;
      if (atl && atl.attackTimeline.length > 1) {
        heatScores = computeHeat([atl.attackTimeline]);
        bucketDetails = buildBucketDetails(heatScores, [
          { label: "Attack Events", timeline: atl.attackTimeline, fmt: fmtInt },
        ]);
      }
      break;
    }
    case "digital":
      if (dtl) {
        heatScores = computeHeat([dtl.errorRateTimeline, dtl.lcpTimeline, dtl.durationTimeline]);
        bucketDetails = buildBucketDetails(heatScores, [
          { label: "Events", timeline: dtl.eventsTimeline, isTraffic: true, fmt: fmtInt },
          { label: "Error Rate", timeline: dtl.errorRateTimeline, fmt: fmtPct2, metricKey: "dt.rum.error.count" },
          { label: "Avg Duration", timeline: dtl.durationTimeline, fmt: fmtMs2, metricKey: "dt.rum.useraction.duration" },
          { label: "LCP", timeline: dtl.lcpTimeline, fmt: fmtMs2, metricKey: "dt.rum.useraction.largest_contentful_paint" },
          { label: "TTFB", timeline: dtl.ttfbTimeline, fmt: fmtMs2, metricKey: "dt.rum.useraction.time_to_first_byte" },
        ]);
      }
      break;
    case "platform":
      if (ptl) {
        heatScores = computeHeat([ptl.cpuTimeline, ptl.memTimeline]);
        bucketDetails = buildBucketDetails(heatScores, [
          { label: "CPU Usage", timeline: ptl.cpuTimeline, fmt: fmtPct2, metricKey: "dt.host.cpu.usage" },
          { label: "Memory Usage", timeline: ptl.memTimeline, fmt: fmtPct2, metricKey: "dt.host.mem.usage" },
        ]);
      }
      break;
    default:
      break;
  }

  // Override with custom metrics if configured and they returned data
  if (customMetrics && customMetrics.length > 0) {
    const validCustom = customMetrics.filter((m) => m.timeline.length > 1);
    if (validCustom.length > 0) {
      // For inverted metrics (high is good), negate the timeline so low values become hot
      const heatTimelines = validCustom.map((m) => m.inverted ? m.timeline.map((v) => -v) : m.timeline);
      heatScores = computeHeat(heatTimelines, (index, bucketIndex) => {
        const metric = validCustom[index];
        const config = heatMetricConfigs?.find((item) => item.label === metric.label);
        return !metric.inverted || config?.warningThreshold === undefined || metric.timeline[bucketIndex] <= config.warningThreshold;
      });
      bucketDetails = buildBucketDetails(heatScores, validCustom.map((m) => ({
        label: m.label,
        timeline: m.timeline,
        isTraffic: m.isTraffic,
        inverted: m.inverted,
        fmt: m.fmt,
        metricKey: m.metricKey,
        exploreAppPath: m.exploreAppPath,
        timeframe: m.timeframe,
      })));
    }
  }

  // ─── Assessment items ──────────────────────────────────────────────────────
  // When heat metric configs are provided (always the case when Metrics tab is configured),
  // derive assessment directly from the same bucket data — no separate threshold config needed.
  const useMetricAssessment = heatMetricConfigs && heatMetricConfigs.length > 0 && bucketDetails.length > 0;
  let allItems: AssessmentItem[];
  if (useMetricAssessment) {
    allItems = assessFromBucketDetails(bucketDetails, heatMetricConfigs);
  } else {
    switch (persona) {
      case "developer": allItems = assessDeveloper(cur, prev, t, tf); break;
      case "sre": allItems = assessSre(cur, prev, t, tf); break;
      case "platform": allItems = assessPlatform(cur, prev, t, tf); break;
      case "security": allItems = assessSecurity(cur, prev, t, tf); break;
      case "dba": allItems = assessDba(cur, prev, t, tf); break;
      case "network": allItems = assessNetwork(cur, prev, t, tf); break;
      case "digital": allItems = assessDigital(cur, prev, t, tf); break;
      case "devops": allItems = assessDevops(cur, prev, t, tf); break;
      default: allItems = assessDeveloper(cur, prev, t, tf);
    }
  }

  // Mark recovering items for persona-based assessment (significantly improved vs prior period)
  if (!useMetricAssessment) {
    allItems = allItems.map(item => ({
      ...item,
      recovering: item.severity !== "red" && item.trend === "down" && (item.trendPct ?? 0) <= -30 && item.previousValue !== undefined,
    }));
  }

  const redItems = allItems.filter((i) => i.severity === "red");
  const yellowItems = allItems.filter((i) => i.severity === "yellow");
  const existingGreenItems = allItems.filter((i) => i.severity === "green");
  // Skip supplemental green items when using metric-driven assessment (already covers all configured metrics)
  const supplementalGreen = useMetricAssessment ? [] : buildGreenItems(allItems, cur);
  let greenItems = [...existingGreenItems, ...supplementalGreen];

  // When no data came back from any query for this timeframe, show a helpful "quiet" item
  const hasAnyData = Object.values(cur).some((v) => v !== null);
  const hasActiveCustomMetrics = customMetrics && customMetrics.some((m) => m.timeline.length > 1);
  if (!hasAnyData && !hasActiveCustomMetrics) {
    greenItems = [{
      severity: "green",
      title: "No Activity in This Timeframe",
      detail: `No significant events or metrics were detected in ${tf.label}. This may indicate a quiet monitoring period, no traffic in the selected window, or that specific metric types are not yet available in this environment.`,
      recommendation: `Try a longer timeframe (Today, Yesterday, or Last 7 Days) to see activity patterns. Check Infrastructure & Operations to verify agents are reporting.`,
      builtinAppPath: "dynatrace.infraops",
      builtinAppLabel: "Infrastructure & Operations",
    }];
  } else if (redItems.length === 0 && yellowItems.length === 0 && greenItems.length === 0) {
    if (hasActiveCustomMetrics) {
      greenItems = [{
        severity: "green",
        title: "Custom Metrics Active",
        detail: `${customMetrics!.length} custom metric(s) are monitoring this persona. All values are within normal ranges. Check the heat strip for time-based anomaly patterns.`,
        recommendation: `Review the heat strip to identify time buckets with elevated activity. Adjust thresholds in Settings → Metrics if you want alert-level notifications.`,
        builtinAppPath: "dynatrace.notebooks",
        builtinAppLabel: "Notebooks",
      }];
    } else {
      greenItems = [{
        severity: "green",
        title: "No Activity in This Timeframe",
        detail: `No significant events or metrics were detected in ${tf.label}. This may indicate a quiet monitoring period, no traffic in the selected window, or that specific metric types are not yet available in this environment.`,
        recommendation: `Try a longer timeframe (Today, Yesterday, or Last 7 Days) to see activity patterns. Check Infrastructure & Operations to verify agents are reporting.`,
        builtinAppPath: "dynatrace.infraops",
        builtinAppLabel: "Infrastructure & Operations",
      }];
    }
  }

  // ─── Single source of truth: calculate score FIRST, then derive color ─────
  const totalItems = redItems.length + yellowItems.length + greenItems.length;
  const healthScore = totalItems === 0 ? 100 : Math.max(0, Math.round(100 - (redItems.length * 25 + yellowItems.length * 10) / Math.max(1, totalItems) * 4));
  
  const overallHealth = healthSeverity(healthScore, healthScoreThresholds);
  
  const narrative = (redItems.length === 0 && yellowItems.length === 0 && !hasAnyData)
    ? `No monitoring data found for ${tf.label}. Ensure Dynatrace agents are active and the environment has traffic in this window.`
    : buildNarrative(allItems, persona, tf, cur, prev);

  return { redItems, yellowItems, greenItems, overallHealth, healthScore, narrative, dataAvailable: true, heatScores, bucketLabel: tf.bucketLabel, bucketDetails };
}
