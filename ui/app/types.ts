export type PersonaId = string;


export type Severity = "red" | "yellow" | "green";

export type Trend = "up" | "down" | "stable";

export interface PersonaDef {
  id: PersonaId;
  label: string;
  icon: string;
  description: string;
  tabSummary: string;
  basePersonaId?: PersonaId;
}

export interface AppLink {
  label: string;
  appPath: string;
  docsUrl: string;
  enabled: boolean;
}

export interface ThresholdConfig {
  errorRateRedPct: number;
  errorRateYellowPct: number;
  responseTimeRedMs: number;
  responseTimeYellowMs: number;
  logErrorsRedCount: number;
  logErrorsYellowCount: number;
  problemsRed: number;
  problemsYellow: number;
  sloViolationsRed: number;
  sloViolationsYellow: number;
  cpuRedPct: number;
  cpuYellowPct: number;
  memRedPct: number;
  memYellowPct: number;
  podRestartsRed: number;
  podRestartsYellow: number;
  vulnCriticalRed: number;
  vulnHighRed: number;
  vulnHighYellow: number;
  attacksRed: number;
  attacksYellow: number;
  dbRtRedMs: number;
  dbRtYellowMs: number;
  networkErrorsRed: number;
  networkErrorsYellow: number;
  sessionErrorRateRedPct: number;
  sessionErrorRateYellowPct: number;
  lcpRedMs: number;
  lcpYellowMs: number;
  deploymentFailuresRed: number;
  deploymentFailuresYellow: number;
}

export type MetricDisplayUnit = "raw" | "ms" | "ns->ms" | "µs->ms" | "pct" | "count" | "cls";

export interface DimensionConfig {
  /** Comma-separated list of dimension keys or display names */
  dimensions: string;
  /** Optional description of the configured dimensions */
  label?: string;
}

export interface HeatMetricConfig {
  label: string;
  metricKey: string;
  aggregation: "avg" | "sum";
  isTraffic?: boolean;
  displayUnit?: MetricDisplayUnit;
  type?: "single" | "ratio" | "dql";
  displaySuffix?: string;
  averageOrderValue?: number;
  averageOrderValueCurrency?: string;
  denominatorKey?: string;
  dqlQuery?: string;
  drilldownQuery?: string;
  drilldownHistoryQuery?: string;
  drilldownDimensionQuery?: string;
  drilldownDimensionFirstField?: string;
  drilldownDimensionSecondField?: string;
  drilldownDimensionFirstLabel?: string;
  drilldownDimensionSecondLabel?: string;
  drilldownDimensionDisplayUnit?: MetricDisplayUnit;
  drilldownLinkTemplate?: string;
  appFilterField?: string;
  appFilterValue?: string;
  /** Runtime-only frontend scope; not saved in metric settings. */
  appScope?: string;
  /** Runtime-only guard for Mobile Experience queries; not saved in metric settings. */
  appScopeType?: "mobile";
  warningThreshold?: number;
  criticalThreshold?: number;
  exploreAppPath?: string;
  /** When set, the Investigate button checks if the app is deployed before navigating; shows repo link if not */
  repoUrl?: string;
  /** When set, thresholds are calibrated for this many hours and auto-scale with bucket interval */
  thresholdBucketHours?: number;
  /** Dimension configuration for "Follow the Red" drill-down */
  dimensionConfig?: DimensionConfig;
}

export interface PersonaSettings {
  appLinks: AppLink[];
  thresholds: Partial<ThresholdConfig>;
  heatMetrics?: HeatMetricConfig[];
  appName?: string;
}

export type FtrPillId = "open" | "forecast" | "diagnose" | "deepDive" | "baseline" | "heatmap" | "dimension" | "impact" | "anomaly" | "simulate" | "skills";
export interface FtrPillSettings {
  order: FtrPillId[];
  hidden: FtrPillId[];
}

export type StripPillId = "hotspot" | "quietNow" | "worstBuckets" | "patterns" | "briefing" | "whatNow" | "handoff" | "deepDive" | "hotnessAssist" | "heatmap" | "forecast";

export interface GlobalSettings {
  defaultPersona: PersonaId;
  refreshIntervalMs: number;
  healthScoreThresholds?: { yellowMin: number; greenMin: number };
  dtIntelligenceEnabled?: boolean;
  deepDiveRiskZ?: number;
  deepDiveLookbackBuckets?: number;
  deepDiveAnalysisDepth?: "30d" | "14d" | "7d";
  ftrPills?: FtrPillSettings;
  stripPills?: { hidden: StripPillId[]; order?: StripPillId[] };
}

export interface SavedSettings {
  personas: Partial<Record<PersonaId, PersonaSettings>>;
  global: Partial<GlobalSettings>;
  customPersonas?: PersonaDef[];
  personaLabels?: Partial<Record<PersonaId, string>>;
  sharedPersonaSettings?: Partial<Record<PersonaId, PersonaSettings>>;
  deletedBuiltInPersonas?: PersonaId[];
}

export interface HeatBucketMetric {
  label: string;
  value: number;
  displayValue: string;
  zScore: number;
  isTraffic?: boolean;
  inverted?: boolean;
  metricKey?: string;
  exploreAppPath?: string;
  bucketRange?: { from: string; to: string };
}

export interface HeatBucketDetail {
  bucketIndex: number;
  zScore: number;
  level: "normal" | "elevated" | "warm" | "spike";
  metrics: HeatBucketMetric[];
}

export interface AssessmentItem {
  severity: Severity;
  title: string;
  detail: string;
  metricValue?: number;
  metricUnit?: string;
  previousValue?: number;
  trend?: Trend;
  trendPct?: number;
  recommendation: string;
  builtinAppPath?: string;
  builtinAppLabel?: string;
  customApp?: { label: string; appPath: string; tab?: string };
  /** The HeatMetricConfig label, set for metric-driven items to enable inline threshold editing */
  metricLabel?: string;
  /** True when this item came from a heat metric with no thresholds configured */
  needsThreshold?: boolean;
  /** True when this item was previously in a worse state but is now measurably improving */
  recovering?: boolean;
  /** Per-bucket timeline values for the inline miniature sparkline chart */
  sparkline?: number[];
}

export interface Assessment {
  redItems: AssessmentItem[];
  yellowItems: AssessmentItem[];
  greenItems: AssessmentItem[];
  overallHealth: Severity;
  /** 0–100: 100 = all green, penalizes yellow and red items weighted by count */
  healthScore: number;
  narrative: string;
  dataAvailable: boolean;
  heatScores: number[];
  bucketLabel: string;
  bucketDetails: HeatBucketDetail[];
}

// ─── Query result shapes ───────────────────────────────────────────────

export interface ServiceHealthResult {
  totalErrors: number;
  totalRequests: number;
  avgRtMs: number;
  errorRatePct: number;
  rtTimeline: number[];
  errorTimeline: number[];
  requestTimeline: number[];
}

export interface LogErrorsResult {
  totalLogErrors: number;
  logTimeline: number[];
}

export interface HostHealthResult {
  avgCpuPct: number;
  avgMemPct: number;
  highCpuHosts: number;
  highMemHosts: number;
  totalHosts: number;
  cpuTimeline: number[];
}

export interface K8sResult {
  totalPodRestarts: number;
  totalNotReadyPods: number;
}

export interface SecurityResult {
  criticalVulns: number;
  highVulns: number;
  mediumVulns: number;
  totalAttacks: number;
  exploitedAttacks: number;
}

export interface DatabaseResult {
  avgRtMs: number;
  totalErrors: number;
  slowQueries: number;
  rtTimeline: number[];
}

export interface NetworkResult {
  totalNetErrors: number;
  connectivityEvents: number;
}

export interface DigitalExpResult {
  sessionErrorRatePct: number;
  totalSessions: number;
  totalErrors: number;
  avgLcpMs: number;
  avgTtfbMs: number;
  avgFcpMs: number;
  avgDurationMs: number;
  avgApdex: number;
  syntheticFailures: number;
  lcpTimeline: number[];
}

export interface DeploymentResult {
  totalDeployments: number;
  workflowFailures: number;
  releaseEvents: number;
}

export interface DigitalTimelapseResult {
  errorRateTimeline: number[];
  durationTimeline: number[];
  lcpTimeline: number[];
  ttfbTimeline: number[];
  eventsTimeline: number[];
}

export interface PlatformTimelineResult {
  cpuTimeline: number[];
  memTimeline: number[];
}

export interface SecurityTimelapseResult {
  attackTimeline: number[];
}

export interface AllQueryResults {
  serviceHealth: ServiceHealthResult | null;
  logErrors: LogErrorsResult | null;
  hostHealth: HostHealthResult | null;
  k8s: K8sResult | null;
  security: SecurityResult | null;
  database: DatabaseResult | null;
  network: NetworkResult | null;
  digitalExp: DigitalExpResult | null;
  deployments: DeploymentResult | null;
  digitalTimelapse: DigitalTimelapseResult | null;
  platformTimeline: PlatformTimelineResult | null;
  securityTimelapse?: SecurityTimelapseResult | null;
}

export interface TimeframeInfo {
  label: string;
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  prevLabel: string;
  interval: string;
  bucketLabel: string;
}
