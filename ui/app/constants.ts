import type { PersonaDef, PersonaId, AppLink, ThresholdConfig, HeatMetricConfig, DimensionConfig, SavedSettings, FtrPillId, FtrPillSettings, StripPillId } from "./types";
import appConfig from "../../app.config.json" with { type: "json" };

export const APP_VERSION = appConfig.app.version;
export const REPO_URL = "https://github.com/TechShady/NavigatorIQ";
export const STATE_PREFIX = "iq";

export const NOOP_QUERY = "fetch logs | limit 0";
export const SESSION_ERROR_RATE_LABEL = "Errors per Active Session-Minute";

export const FTR_PILLS: { id: FtrPillId; label: string }[] = [
  { id: "open", label: "Open in Dynatrace" }, { id: "forecast", label: "Forecast" },
  { id: "diagnose", label: "Diagnose" }, { id: "deepDive", label: "Deep Dive" },
  { id: "baseline", label: "Baseline" }, { id: "heatmap", label: "Heatmap" },
  { id: "dimension", label: "Dimension" }, { id: "impact", label: "Impact" },
  { id: "anomaly", label: "Anomaly" }, { id: "simulate", label: "Simulate" },
  { id: "skills", label: "Skills" },
];

export const FTR_PILL_SECTIONS: { label: string; ids: FtrPillId[] }[] = [
  { label: "Triage",      ids: ["anomaly", "diagnose", "impact"] },
  { label: "Investigate", ids: ["deepDive", "heatmap", "baseline", "dimension"] },
  { label: "Predict",     ids: ["forecast", "simulate"] },
  { label: "Act",         ids: ["open", "skills"] },
];

export const STRIP_PILLS: { id: StripPillId; label: string }[] = [
  { id: "hotspot", label: "🔥 Hotspot" }, { id: "quietNow", label: "🌙 Quiet Now" },
  { id: "worstBuckets", label: "📊 Worst Buckets" }, { id: "patterns", label: "🗂 Patterns" },
  { id: "briefing", label: "📋 Briefing" }, { id: "whatNow", label: "🧭 What Now?" },
  { id: "handoff", label: "📤 Handoff" }, { id: "deepDive", label: "🔬 Deep Dive" },
  { id: "hotnessAssist", label: "🔥 Hotness Assist" }, { id: "heatmap", label: "📅 Heatmap" },
  { id: "forecast", label: "📈 Forecast" },
];

export function resolveStripPills(settings?: { hidden?: unknown[]; order?: unknown[] }): { hidden: StripPillId[]; order: StripPillId[] } {
  const ids = STRIP_PILLS.map(p => p.id);
  const isId = (v: unknown): v is StripPillId => typeof v === "string" && (ids as string[]).includes(v);
  const hidden = [...new Set((settings?.hidden ?? []).filter(isId))];
  const orderRaw = Array.isArray(settings?.order) ? settings.order.filter(isId) : [];
  const order = [...new Set([...orderRaw, ...ids])] as StripPillId[];
  return { hidden, order };
}

export function resolveFtrPills(settings?: FtrPillSettings): FtrPillSettings {
  const ids = FTR_PILLS.map(pill => pill.id);
  const isPill = (id: unknown): id is FtrPillId => typeof id === "string" && ids.some(known => known === id);
  const order = Array.isArray(settings?.order) ? settings.order.filter(isPill) : [];
  const hidden = Array.isArray(settings?.hidden) ? settings.hidden.filter(isPill) : [];
  return { order: [...new Set([...order, ...ids])], hidden: [...new Set(hidden)] };
}

export const IQ_WHATS_NEW: string[] = [
  "Show verified Smartscape blast radius for Digital error-intensity app rows",
  "Fix oversized error-intensity history queries in Follow the Red investigations",
  "Configure 30-day analysis windows for Follow the Red investigations",
  "Compare non-crash errors per active session-minute across Digital and Mobile apps",
  "Restore older Mobile Error Rate settings to the current normalized metric and improve Follow the Red layout",
  "Compare observed session counts alongside Digital and Mobile error-intensity app breakdowns",
  "Open the current tenant's Knowledgebase App from Follow the Red Skills to upload a downloaded skill",
  "Choose preset or custom timeframes with adaptive heat buckets and a confirmation for ranges over seven days",
  "Filter persona queries and investigations by Dynatrace segments from the main header",
  "Follow the Red Skills creates a downloadable Copilot or Claude Code investigation skill for each row",
  "Follow the Red and Impact share fixed time ranges and use returned heat-bucket timestamps",
  "Impact retries oversized trace-call joins by callee service while preserving request coverage",
  "Simulation automatically retries scan-limited history in smaller hourly-aligned windows",
  "Export Simulate scenarios, evidence and charts as a printable PDF",
  "Simulation explains unavailable scenarios alongside the result and identifies failed evidence checks",
  "DBA Impact explores calling-service topology; Network Impact uses verified host topology",
  "DBA and Network simulation use scoped database-trace and host-network traffic proxies",
  "DBA and Network Follow the Red rows include scoped history and dimension queries",
  "DBA and Network metrics include built-in Follow the Red breakdowns",
  "Simulation loads metric and traffic history concurrently, with a prominent spinner and clearer coverage requirements",
  "Simulation charts expand their axes for large scenarios and explain incomplete or invalid predictions",
  "Follow the Red and Impact use Smartscape identities and names for supported entities",
  "Host simulation uses host NIC received-byte history as its traffic proxy",
  "Simulation charts label both axes and compare observed and scenario values; frontend history uses smaller query chunks",
  "Simulate uses independent 30, 60 or 90-day history and compares recent versus earlier correlation",
  "Launch directly into the remaining persona when all others have been removed",
  "Simulate traffic scenarios for Follow the Red rows using scoped history and evidence checks",
  "Personalize Follow the Red pill visibility and order in General settings",
  "Impact maps incoming and outgoing calls across entity types, including hosts",
  "Mobile Impact shows verified frontend topology and flags events missing frontend IDs",
  "Search inside Digital and Mobile Experience application dropdowns in Settings",
  "Delete shared personas and restore built-in personas from Settings",
  "Diagnose displays Dynatrace Intelligence only when enabled in General settings",
  "Diagnose PDF reports include the current Dynatrace Intelligence analysis",
  "Export Impact as a printable PDF, including displayed blast-radius charts and expanded hop analysis",
  "Mobile and custom DQL Diagnose now include Dynatrace Intelligence guidance using the selected row and measured history",
  "Mobile Impact shows recorded session errors and crashes, with blast radius when frontend identity and relationships are verified",
  "Follow the Red defaults to the selected bucket, with a Timeframe option",
  "Metric forecasts exclude partial boundary buckets and preserve missing time intervals",
  "Impact prioritizes operational Smartscape links, flags omitted relationships, and supports deeper hop exploration",
  "Expand Impact hop analysis for per-hop summaries, flow, ranked paths, trends, and evidence coverage",
  "Drag popup title bars to reposition windows without covering off-screen details",
  "Follow the Red Diagnose adds animated, persona- and entity-aware Dynatrace Intelligence guidance",
  "Impact compares conversion outcomes for sessions with errors on selected app pages",
  "Filter Digital Experience clones, break down conversion, and open custom DQL rows in the configured app",
  "Track Digital Experience error rate alongside error count",
  "Calculate Mobile Experience Error Rate from error events rather than affected sessions",
  "Filter Mobile Experience to mobile apps and estimate conversion value with AOV",
  "Clone, rename, import, and export personas",
  "Deep Dive adds All-Bucket Patterns, episode exploration, confidence intervals, and summaries",
  "Save and evaluate held-out watchpoints; review problem and deployment assessments",
];

export const PERSONAS: PersonaDef[] = [
  {
    id: "developer",
    label: "Developer",
    icon: "🧑‍💻",
    description: "Application performance & errors",
    tabSummary: "Service error rates, response times, slow traces, log errors. Recommendations link to Distributed Traces, Services, and Logs apps.",
  },
  {
    id: "sre",
    label: "SRE",
    icon: "🛡️",
    description: "Reliability, SLOs & incidents",
    tabSummary: "Service error rates, response time, log volume, and host health — all viewed through an SLO reliability lens.",
  },
  {
    id: "platform",
    label: "Platform Engineer",
    icon: "⚙️",
    description: "Hosts, containers & infrastructure",
    tabSummary: "Host CPU/memory health, K8s pod restarts, node readiness. Recommendations link to Infrastructure & Operations, Kubernetes, and Hosts apps.",
  },
  {
    id: "k8s",
    label: "Kubernetes",
    icon: "☸️",
    description: "Cluster health & workloads",
    tabSummary: "Node and container CPU/memory, pod restarts, OOMKill events, CPU throttling, and workload availability. Recommendations link to the Kubernetes app.",
  },
  {
    id: "dba",
    label: "DBA",
    icon: "🗄️",
    description: "Database performance & queries",
    tabSummary: "Database response times, connection failures, slow queries. Recommendations link to Databases, Distributed Traces, and Logs apps.",
  },
  {
    id: "network",
    label: "Network Admin",
    icon: "🌐",
    description: "Network health & connectivity",
    tabSummary: "Network errors, connectivity failures, traffic anomalies. Recommendations link to Network Monitoring, Smartscape, and Infrastructure apps.",
  },
  {
    id: "digital",
    label: "Digital Experience",
    icon: "📊",
    description: "User experience & business KPIs",
    tabSummary: "RUM error rates, Core Web Vitals (LCP, CLS, INP), Apdex, Synthetic failures. Recommendations link to Digital Experience, Session Replay, and User Journey apps.",
  },
  {
    id: "mobile",
    label: "Mobile Experience",
    icon: "📱",
    description: "Mobile sessions, errors & crashes",
    tabSummary: "Mobile session counts, usage-normalized error rate, crash-session counts, and session crash rate. Includes per-app Follow the Red, history, and country/OS breakdowns.",
  },
  {
    id: "devops",
    label: "DevOps / CI/CD",
    icon: "🏗️",
    description: "Deployments, pipelines & automation",
    tabSummary: "Deployment events, workflow failures, release issues. Recommendations link to Workflows, Releases, Kubernetes, and OpenPipeline apps.",
  },
];

export function availablePersonas(settings: Pick<SavedSettings, "customPersonas" | "personaLabels" | "deletedBuiltInPersonas">): PersonaDef[] {
  const deleted = new Set(settings.deletedBuiltInPersonas ?? []);
  const personas = [
    ...PERSONAS.filter(persona => !deleted.has(persona.id)).map(persona => ({ ...persona, label: settings.personaLabels?.[persona.id] ?? persona.label })),
    ...(settings.customPersonas ?? []),
  ];
  return personas.length ? personas : [PERSONAS[0]];
}

export const DEFAULT_APP_LINKS: Record<PersonaId, AppLink[]> = {
  developer: [
    { label: "Distributed Tracing", appPath: "dynatrace.distributedtracing", docsUrl: "https://docs.dynatrace.com/docs/observe/application-observability/distributed-tracing", enabled: true },
    { label: "Services", appPath: "dynatrace.services", docsUrl: "https://docs.dynatrace.com/docs/observe/application-observability/services", enabled: true },
    { label: "Logs", appPath: "dynatrace.logs", docsUrl: "https://docs.dynatrace.com/docs/observe/logs", enabled: true },
    { label: "Notebooks", appPath: "dynatrace.notebooks", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/notebooks", enabled: true },
    { label: "Dashboards", appPath: "dynatrace.dashboards", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/dashboards-new", enabled: true },
  ],
  sre: [
    { label: "Problems", appPath: "dynatrace.davis.problems", docsUrl: "https://docs.dynatrace.com/docs/discover-dynatrace/platform/davis-ai/root-cause-analysis/davis-problems-app", enabled: true },
    { label: "SLOs", appPath: "dynatrace.service.level.objectives", docsUrl: "https://docs.dynatrace.com/docs/observe/service-level-objectives", enabled: true },
    { label: "Anomaly Detection", appPath: "dynatrace.davis.anomaly.detection", docsUrl: "https://docs.dynatrace.com/docs/observe/davis-ai/anomaly-detection", enabled: true },
    { label: "Dashboards", appPath: "dynatrace.dashboards", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/dashboards-new", enabled: true },
    { label: "Workflows", appPath: "dynatrace.automations", docsUrl: "https://docs.dynatrace.com/docs/deliver/workflows", enabled: true },
  ],
  platform: [
    { label: "Infrastructure & Operations", appPath: "dynatrace.infraops", docsUrl: "https://docs.dynatrace.com/docs/observe/infrastructure-monitoring", enabled: true },
    { label: "Hosts", appPath: "dynatrace.infraops", docsUrl: "https://docs.dynatrace.com/docs/observe/infrastructure-monitoring/hosts", enabled: true },
    { label: "Kubernetes", appPath: "dynatrace.kubernetes", docsUrl: "https://docs.dynatrace.com/docs/observe/infrastructure-monitoring/container-platform-monitoring/kubernetes", enabled: true },
    { label: "OpenPipeline", appPath: "dynatrace.settings/settings/process-openpipeline", docsUrl: "https://docs.dynatrace.com/docs/manage/openpipeline", enabled: true },
    { label: "Extensions", appPath: "dynatrace.extensions", docsUrl: "https://docs.dynatrace.com/docs/extend-dynatrace/extensions20", enabled: true },
  ],
  k8s: [
    { label: "Kubernetes", appPath: "dynatrace.kubernetes", docsUrl: "https://docs.dynatrace.com/docs/observe/infrastructure-monitoring/container-platform-monitoring/kubernetes", enabled: true },
    { label: "Infrastructure & Operations", appPath: "dynatrace.infraops", docsUrl: "https://docs.dynatrace.com/docs/observe/infrastructure-monitoring", enabled: true },
    { label: "Logs", appPath: "dynatrace.logs", docsUrl: "https://docs.dynatrace.com/docs/observe/logs", enabled: true },
    { label: "Problems", appPath: "dynatrace.davis.problems", docsUrl: "https://docs.dynatrace.com/docs/discover-dynatrace/platform/davis-ai/root-cause-analysis/davis-problems-app", enabled: true },
    { label: "Dashboards", appPath: "dynatrace.dashboards", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/dashboards-new", enabled: true },
  ],
  security: [
    { label: "Application Security", appPath: "dynatrace.security.analytics", docsUrl: "https://docs.dynatrace.com/docs/secure/application-security", enabled: true },
    { label: "Vulnerabilities", appPath: "dynatrace.security.vulnerabilities", docsUrl: "https://docs.dynatrace.com/docs/secure/application-security/vulnerability-analytics", enabled: true },
    { label: "Attacks", appPath: "dynatrace.security.attacks", docsUrl: "https://docs.dynatrace.com/docs/secure/application-security/attack-protection", enabled: true },
    { label: "Security Posture", appPath: "dynatrace.security.posture.management", docsUrl: "https://docs.dynatrace.com/docs/secure/security-posture-management", enabled: true },
    { label: "Notebooks", appPath: "dynatrace.notebooks", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/notebooks", enabled: true },
  ],
  dba: [
    { label: "Databases", appPath: "dynatrace.database.overview", docsUrl: "https://docs.dynatrace.com/docs/observe/applications-and-microservices/databases", enabled: true },
    { label: "Distributed Tracing", appPath: "dynatrace.distributedtracing", docsUrl: "https://docs.dynatrace.com/docs/observe/application-observability/distributed-tracing", enabled: true },
    { label: "Logs", appPath: "dynatrace.logs", docsUrl: "https://docs.dynatrace.com/docs/observe/logs", enabled: true },
    { label: "Dashboards", appPath: "dynatrace.dashboards", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/dashboards-new", enabled: true },
    { label: "Problems", appPath: "dynatrace.davis.problems", docsUrl: "https://docs.dynatrace.com/docs/discover-dynatrace/platform/davis-ai/root-cause-analysis/davis-problems-app", enabled: true },
  ],
  network: [
    { label: "Network Monitoring", appPath: "dynatrace.infraops/explorer/Network", docsUrl: "https://docs.dynatrace.com/docs/observe/infrastructure-monitoring/network-monitoring", enabled: true },
    { label: "Infrastructure & Operations", appPath: "dynatrace.infraops", docsUrl: "https://docs.dynatrace.com/docs/observe/infrastructure-monitoring", enabled: true },
    { label: "Problems", appPath: "dynatrace.davis.problems", docsUrl: "https://docs.dynatrace.com/docs/discover-dynatrace/platform/davis-ai/root-cause-analysis/davis-problems-app", enabled: true },
    { label: "Distributed Tracing", appPath: "dynatrace.distributedtracing", docsUrl: "https://docs.dynatrace.com/docs/observe/application-observability/distributed-tracing", enabled: true },
    { label: "Dashboards", appPath: "dynatrace.dashboards", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/dashboards-new", enabled: true },
  ],
  digital: [
    { label: "Digital Experience", appPath: "dynatrace.experience.vitals", docsUrl: "https://docs.dynatrace.com/docs/observe/digital-experience", enabled: true },
    { label: "Session Replay", appPath: "dynatrace.experience.vitals", docsUrl: "https://docs.dynatrace.com/docs/observe/digital-experience/session-replay", enabled: true },
    { label: "Synthetic Monitoring", appPath: "dynatrace.synthetic", docsUrl: "https://docs.dynatrace.com/docs/observe/synthetic-monitoring", enabled: true },
    { label: "Dashboards", appPath: "dynatrace.dashboards", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/dashboards-new", enabled: true },
    { label: "Business Analytics", appPath: "dynatrace.biz.explore", docsUrl: "https://docs.dynatrace.com/docs/observe/business-analytics", enabled: true },
  ],
  mobile: [
    { label: "Digital Experience", appPath: "dynatrace.experience.vitals", docsUrl: "https://docs.dynatrace.com/docs/observe/digital-experience", enabled: true },
    { label: "Errors", appPath: "dynatrace.error.inspector", docsUrl: "https://docs.dynatrace.com/docs/observe/digital-experience", enabled: true },
    { label: "Dashboards", appPath: "dynatrace.dashboards", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/dashboards-new", enabled: true },
    { label: "Notebooks", appPath: "dynatrace.notebooks", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/notebooks", enabled: true },
  ],
  devops: [
    { label: "Workflows", appPath: "dynatrace.automations", docsUrl: "https://docs.dynatrace.com/docs/deliver/workflows", enabled: true },
    { label: "Releases", appPath: "dynatrace.site.reliability.guardian", docsUrl: "https://docs.dynatrace.com/docs/deliver/release-monitoring", enabled: true },
    { label: "OpenPipeline", appPath: "dynatrace.settings/settings/process-openpipeline", docsUrl: "https://docs.dynatrace.com/docs/manage/openpipeline", enabled: true },
    { label: "Kubernetes", appPath: "dynatrace.kubernetes", docsUrl: "https://docs.dynatrace.com/docs/observe/infrastructure-monitoring/container-platform-monitoring/kubernetes", enabled: true },
    { label: "Notebooks", appPath: "dynatrace.notebooks", docsUrl: "https://docs.dynatrace.com/docs/observe/dashboards-and-notebooks/notebooks", enabled: true },
  ],
};

export const CUSTOM_APPS = {
  userJourney: { label: "User Journey & Experience", appPath: "my.user.journey.app" },
  servicesOverview: { label: "Services Overview", appPath: "my.backend.overview.app" },
  frontendOverview: { label: "Frontend Overview", appPath: "my.frontend.overview.app" },
};

const N1_DQL_QUERY = `fetch spans, from:\${from}, to:\${to}
| filter db.system != "null"
| fieldsAdd slot = bin(start_time, \${interval})
| summarize c=count(), s=sum(aggregation.count),
            c1=countif(aggregation.count > 1), s1=sum(if(aggregation.count > 1, aggregation.count)),
            by: {slot}
| fieldsAdd value = toDouble(s1) - toDouble(c1)
| sort slot asc`;

const CHATTY_DQL_QUERY = `fetch spans, from:\${from}, to:\${to}
| filter isNotNull(dt.smartscape.service)
| fieldsAdd slot = bin(start_time, \${interval}), svc = coalesce(getNodeName(dt.smartscape.service), toString(dt.smartscape.service))
| summarize calls = count(), by: {slot, svc}
| filter calls > 100
| summarize value = count(), by: {slot}
| sort slot asc`;

const CIRCULAR_DQL_QUERY = `fetch spans, from:\${from}, to:\${to}
| filter isNotNull(dt.smartscape.service)
| fieldsAdd slot = bin(start_time, \${interval}), svc = coalesce(getNodeName(dt.smartscape.service), toString(dt.smartscape.service)), tid = toString(trace.id)
| summarize appearances = count(), by: {slot, tid, svc}
| filter appearances > 1
| summarize value = countDistinct(svc), by: {slot}
| sort slot asc`;

const SLOW_DQL_QUERY = `fetch spans, from:\${from}, to:\${to}
| filter isNotNull(dt.smartscape.service)
| fieldsAdd slot = bin(start_time, \${interval}), svc = coalesce(getNodeName(dt.smartscape.service), toString(dt.smartscape.service)), dur_ms = toDouble(duration) / 1000000.0
| summarize avg_dur = avg(dur_ms), p99_dur = percentile(dur_ms, 99), total_spans = count(), by: {slot, svc}
| fieldsAdd variance_ratio = p99_dur / avg_dur
| filter variance_ratio > 5 and total_spans > 10
| summarize value = count(), by: {slot}
| sort slot asc`;

const DB_QUERY_VOLUME_DQL = `fetch spans, from:\${from}, to:\${to}
| filter isNotNull(db.system)
| makeTimeseries value=count(), interval:\${interval}`;

const DB_AVG_TIME_DQL = `fetch spans, from:\${from}, to:\${to}
| filter isNotNull(db.system)
| makeTimeseries value=avg(toDouble(duration)/1000000.0), interval:\${interval}`;

const DB_P99_TIME_DQL = `fetch spans, from:\${from}, to:\${to}
| filter isNotNull(db.system)
| makeTimeseries value=percentile(toDouble(duration)/1000000.0, 99), interval:\${interval}`;

const DB_SLOW_QUERIES_DQL = `fetch spans, from:\${from}, to:\${to}
| filter isNotNull(db.system)
| filter duration > 500000000
| makeTimeseries value=count(), interval:\${interval}`;

const DB_ERRORS_DQL = `fetch spans, from:\${from}, to:\${to}
| filter isNotNull(db.system)
| filter otel.status_code == "ERROR"
| makeTimeseries value=count(), interval:\${interval}`;

function databaseDrilldown(aggregation: string): string {
  return `fetch spans, from:\${from}, to:\${to}
| filter isNotNull(db.system)
| summarize value=${aggregation}, by:{db.system, db.namespace}
| fieldsAdd displayName=concat(toString(db.system), " / ", coalesce(toString(db.namespace), "Unknown database"))
| filter isNotNull(value)
| sort value desc
| limit 50
| fields displayName, value`;
}

const DB_N1_DRILLDOWN = `fetch spans, from:\${from}, to:\${to}
| filter db.system != "null"
| summarize repeated=sum(if(aggregation.count > 1, aggregation.count)), groups=countIf(aggregation.count > 1), by:{db.system, db.namespace}
| fieldsAdd displayName=concat(toString(db.system), " / ", coalesce(toString(db.namespace), "Unknown database")),
            value=toDouble(repeated) - toDouble(groups)
| filter isNotNull(value)
| sort value desc
| limit 50
| fields displayName, value`;

function networkDrilldown(metricKey: string): string {
  return `timeseries value=sum(${metricKey}, scalar:true), from:\${from}, to:\${to}, by:{dt.smartscape.host}
| filter isNotNull(dt.smartscape.host) and isNotNull(value)
| fields displayName=concat(coalesce(getNodeName(dt.smartscape.host), toString(dt.smartscape.host)), " [", toString(dt.smartscape.host), "]"), entityId=toString(dt.smartscape.host), value
| sort value desc
| limit 50`;
}

function platformHostDrilldown(metricKey: string, aggregation: string): string {
  return `timeseries value=${aggregation}(${metricKey}, scalar:true), from:\${from}, to:\${to}, by:{dt.smartscape.host}
| filter isNotNull(dt.smartscape.host) and isNotNull(value)
| fields displayName=concat(coalesce(getNodeName(dt.smartscape.host), toString(dt.smartscape.host)), " [", toString(dt.smartscape.host), "]"), entityId=toString(dt.smartscape.host), value
| sort value desc
| limit 50`;
}

function platformDiskDrilldown(metricKey: string, aggregation: string): string {
  return `timeseries value=${aggregation}(${metricKey}, scalar:true), from:\${from}, to:\${to}, by:{dt.entity.disk}
| filter isNotNull(dt.entity.disk) and isNotNull(value)
| fields displayName=concat(coalesce(getNodeName(dt.entity.disk), toString(dt.entity.disk)), " [", toString(dt.entity.disk), "]"), entityId=toString(dt.entity.disk), value
| sort value desc
| limit 50`;
}

function platformProcessDrilldown(metricKey: string, aggregation: string): string {
  return `timeseries value=${aggregation}(${metricKey}, scalar:true), from:\${from}, to:\${to}, by:{dt.smartscape.process}
| filter isNotNull(dt.smartscape.process) and isNotNull(value)
| fields displayName=concat(coalesce(getNodeName(dt.smartscape.process), toString(dt.smartscape.process)), " [", toString(dt.smartscape.process), "]"), entityId=toString(dt.smartscape.process), value
| sort value desc
| limit 50`;
}

function k8sNamespaceDrilldown(metricKey: string, aggregation: string): string {
  return `timeseries value=${aggregation}(${metricKey}, scalar:true), from:\${from}, to:\${to}, by:{k8s.namespace.name}
| filter isNotNull(k8s.namespace.name) and isNotNull(value)
| fields displayName=toString(k8s.namespace.name), value
| sort value desc
| limit 50`;
}

function k8sNodeDrilldown(metricKey: string, aggregation: string): string {
  return `timeseries value=${aggregation}(${metricKey}, scalar:true), from:\${from}, to:\${to}, by:{k8s.node.name}
| filter isNotNull(k8s.node.name) and isNotNull(value)
| fields displayName=toString(k8s.node.name), value
| sort value desc
| limit 50`;
}

const DB_ROW = `concat(toString(db.system), " / ", coalesce(toString(db.namespace), "Unknown database"))`;
const NETWORK_ROW = `concat(coalesce(getNodeName(dt.smartscape.host), toString(dt.smartscape.host)), " [", toString(dt.smartscape.host), "]")`;

export function databaseRowFilter(row: string): string {
  return `isNotNull(db.system) and ${DB_ROW} == ${JSON.stringify(row)}`;
}

function databaseDetails(historyAggregation: string, dimensionAggregation: string, n1 = false): Partial<HeatMetricConfig> {
  const row = `fetch spans, from:\${from}, to:\${to}
| filter ${n1 ? 'db.system != "null"' : "isNotNull(db.system)"}
| filter ${DB_ROW} == \${row}`;
  const dimensions = n1
    ? `| summarize repeated=sum(if(aggregation.count > 1, toDouble(aggregation.count), else:0.0)), groups=countIf(aggregation.count > 1), by:{country, os}
| fieldsAdd value=repeated - toDouble(groups)`
    : `| summarize value=${dimensionAggregation}, by:{country, os}`;
  return {
    dimensionConfig: { dimensions: "db.system, db.namespace", label: "by Database system & namespace" },
    drilldownHistoryQuery: `${row}
| makeTimeseries ${historyAggregation}, interval:\${interval}, time:start_time, from:toTimestamp(\${from}), to:toTimestamp(\${to})
| fieldsAdd value=${n1 ? "repeated[] - toDouble(groups[])" : "toDouble(value[])"}`,
    drilldownDimensionQuery: `${row}
| fieldsAdd country=coalesce(toString(db.operation.name), "Unknown operation"), os=coalesce(getNodeName(dt.smartscape.service), toString(dt.smartscape.service), "Unknown service")
${dimensions}
| filter isNotNull(value)
| fields country, os, value`,
    drilldownDimensionFirstLabel: n1 ? "Operation · repeated-span proxy" : "Operation · observed spans",
    drilldownDimensionSecondLabel: n1 ? "Service · repeated-span proxy" : "Service · observed spans",
    drilldownDimensionDisplayUnit: "count",
  };
}

function networkDetails(metricKey: string): Partial<HeatMetricConfig> {
  return {
    dimensionConfig: { dimensions: "dt.smartscape.host", label: "by Host" },
    drilldownHistoryQuery: `timeseries value=sum(${metricKey}), from:\${from}, to:\${to}, interval:\${interval}, by:{dt.smartscape.host}
| filter isNotNull(dt.smartscape.host)
| filter ${NETWORK_ROW} == \${row}
| fieldsAdd value=toDouble(value[])
| fields timeframe, value`,
    drilldownDimensionQuery: `timeseries value=sum(${metricKey}, scalar:true), from:\${from}, to:\${to}, by:{dt.smartscape.host, dt.smartscape.process}
| filter isNotNull(dt.smartscape.host) and isNotNull(value)
| filter ${NETWORK_ROW} == \${row}
| fields country=coalesce(getNodeName(dt.smartscape.process), toString(dt.smartscape.process), "Unknown process"), os=coalesce(getNodeName(dt.smartscape.host), toString(dt.smartscape.host)), value`,
    drilldownDimensionFirstLabel: "Process",
    drilldownDimensionSecondLabel: "Host",
  };
}

function mobileHeatMetric(label: string, seriesAggregation: string, summaryAggregation: string, ratePredicate?: string): HeatMetricConfig {
  const exploreAppPath = "my.mobile.navigation.app";
  const base = `fetch user.sessions, from:\${from}, to:\${to}
| filter dt.rum.application.type == "mobile"`;
  const row = `${base}
| expand frontend.name
| filter frontend.name == \${row}`;
  const indicator = ratePredicate ? `\n| fieldsAdd sessionRate=if(${ratePredicate}, 100.0, else:0.0)` : "";
  const series = `${indicator}
| makeTimeseries value=${seriesAggregation},
    interval:\${interval}, time:start_time,
    from:toTimestamp(\${from}), to:toTimestamp(\${to}), nonempty:true
| fieldsAdd value=toDouble(value[])`;
  const dimensions = ratePredicate
    ? `| summarize numerator=countIf(${ratePredicate}), denominator=count(),
    by:{country=geo.country.name, os=os.name}
| fieldsAdd numerator=toDouble(numerator), denominator=toDouble(denominator)`
    : `| summarize value=${summaryAggregation}, by:{country=geo.country.name, os=os.name}
| fieldsAdd value=toDouble(value)`;
  return {
    label, metricKey: "", aggregation: ratePredicate ? "avg" : "sum", type: "dql",
    isTraffic: false, displayUnit: ratePredicate ? "pct" : "count",
    displaySuffix: ratePredicate ? "%" : undefined,
    dimensionConfig: { dimensions: "frontend.name", label: "by App" },
    dqlQuery: base + series,
    drilldownQuery: `${base}
| expand frontend.name
| filter isNotNull(frontend.name)${indicator}
| summarize value=${summaryAggregation}, by:{displayName=frontend.name}
| fieldsAdd value=toDouble(value)
| sort value desc`,
    drilldownHistoryQuery: row + series,
    drilldownDimensionQuery: `${row}
${dimensions}`,
    drilldownDimensionFirstLabel: "Country",
    drilldownDimensionSecondLabel: "Operating system",
    exploreAppPath,
    drilldownLinkTemplate: `${exploreAppPath}/?app=\${row}`,
  };
}

function frontendSessionErrorRateMetric(persona: "digital" | "mobile"): HeatMetricConfig {
  const mobile = persona === "mobile";
  const exploreAppPath = mobile ? "my.mobile.navigation.app" : "dynatrace.experience.vitals";
  const entityPrefix = mobile ? "MOBILE_APPLICATION-" : "APPLICATION-";
  const filter = `(startsWith(toString(dt.rum.application.entity), "${entityPrefix}") and dt.rum.user_type != "synthetic" and isNotNull(dt.rum.user_type) and \${appFilter})`;
  const series = `{
  errors=sum(dt.frontend.error.count, rate:1m, default:0, filter:error.type != "crash"),
  activeSessions=countDistinct(dt.frontend.session.active.estimated_count, default:0)
}`;
  const samples = `| fieldsAdd samples=iCollectArray(record(ts=getStart(timeframe)+iIndex()*interval, errors=coalesce(errors[], 0), active=coalesce(activeSessions[], 0)))
| expand samples`;
  const source = (by: string, extraFilter = "") => `timeseries ${series},
  ${by}interval:1m, union:true,
  filter:${extraFilter ? filter.replace(" and \${appFilter}", ` and \${appFilter} and ${extraFilter}`) : filter},
  from:\${from}, to:\${to}
${samples}`;
  const timeline = `| makeTimeseries errors=sum(samples[errors], default:0), exposure=sum(samples[active], default:0), time:samples[ts], interval:\${interval}, from:toTimestamp(\${from}), to:toTimestamp(\${to})
| fieldsAdd value=if(exposure[] > 0, errors[] / exposure[], else:0.0)
| fields timeframe, interval, value`;
  return {
    label: SESSION_ERROR_RATE_LABEL, metricKey: "dt.frontend.error.count", aggregation: "sum", type: "dql",
    isTraffic: false, displayUnit: "count", displaySuffix: "/active session-min",
    dimensionConfig: { dimensions: "frontend.name", label: "by App" },
    dqlQuery: `${source("")}
${timeline}`,
    drilldownQuery: `${source("by:{frontend.name}, ")}
| summarize errors=sum(samples[errors]), exposure=sum(samples[active]), by:{displayName=frontend.name}
| fieldsAdd value=if(exposure > 0, errors / exposure, else:0.0)
| fields displayName, value
| sort value desc
| limit 50`,
    drilldownHistoryQuery: `${source("", "frontend.name == \${row}")}
${timeline}`,
    drilldownDimensionQuery: `fetch user.events, from:\${from}, to:\${to}
| filter startsWith(toString(dt.rum.application.entity), "${entityPrefix}")
| filter frontend.name == \${row}
| filter dt.rum.user_type != "synthetic" and isNotNull(dt.rum.user_type)
| filter characteristics.has_error == true
| summarize value=count(), by:{country=geo.country.name, os=os.name}
| sort value desc`,
    drilldownDimensionFirstLabel: "Country",
    drilldownDimensionSecondLabel: "Operating system",
    exploreAppPath,
    ...(mobile ? { drilldownLinkTemplate: `${exploreAppPath}/?app=\${row}` } : {}),
  };
}

export const DEFAULT_HEAT_METRICS: Record<PersonaId, HeatMetricConfig[]> = {
  developer: [
    { label: "Error Count", metricKey: "dt.service.request.failure_count", aggregation: "sum", isTraffic: false, displayUnit: "count", warningThreshold: 50, criticalThreshold: 200, exploreAppPath: "dynatrace.services", dimensionConfig: { dimensions: "dt.smartscape.service", label: "by Service" } },
    { label: "Response Time", metricKey: "dt.service.request.response_time", aggregation: "avg", isTraffic: false, displayUnit: "ns->ms", warningThreshold: 500, criticalThreshold: 2000, exploreAppPath: "dynatrace.distributedtracing", dimensionConfig: { dimensions: "dt.smartscape.service", label: "by Service" } },
    { label: "Request Volume", metricKey: "dt.service.request.count", aggregation: "sum", isTraffic: true, displayUnit: "count" },
    { label: "Error Rate", metricKey: "dt.service.request.failure_count", denominatorKey: "dt.service.request.count", aggregation: "sum", type: "ratio", isTraffic: false, displayUnit: "pct", warningThreshold: 5, criticalThreshold: 10, exploreAppPath: "dynatrace.services", dimensionConfig: { dimensions: "dt.smartscape.service", label: "by Service" } },
    { label: "N+1 Queries", metricKey: "", aggregation: "sum", type: "dql", isTraffic: false, displayUnit: "count", dqlQuery: N1_DQL_QUERY, warningThreshold: 50, criticalThreshold: 100, thresholdBucketHours: 1, exploreAppPath: "my.pattern.problems.app", repoUrl: "https://github.com/TechShady/pattern-problem-app" },
    { label: "Chatty APIs", metricKey: "", aggregation: "sum", type: "dql", isTraffic: false, displayUnit: "count", dqlQuery: CHATTY_DQL_QUERY, warningThreshold: 5, criticalThreshold: 15, thresholdBucketHours: 1, exploreAppPath: "my.pattern.problems.app", repoUrl: "https://github.com/TechShady/pattern-problem-app" },
    { label: "Circular Deps", metricKey: "", aggregation: "sum", type: "dql", isTraffic: false, displayUnit: "count", dqlQuery: CIRCULAR_DQL_QUERY, warningThreshold: 3, criticalThreshold: 10, thresholdBucketHours: 1, exploreAppPath: "my.pattern.problems.app", repoUrl: "https://github.com/TechShady/pattern-problem-app" },
    { label: "Slow Consumers", metricKey: "", aggregation: "sum", type: "dql", isTraffic: false, displayUnit: "count", dqlQuery: SLOW_DQL_QUERY, warningThreshold: 5, criticalThreshold: 15, thresholdBucketHours: 1, exploreAppPath: "my.pattern.problems.app", repoUrl: "https://github.com/TechShady/pattern-problem-app" },
  ],
  sre: [
    { label: "Errors", metricKey: "dt.service.request.failure_count", aggregation: "sum", isTraffic: false, displayUnit: "count", warningThreshold: 50, criticalThreshold: 200, exploreAppPath: "dynatrace.services", dimensionConfig: { dimensions: "dt.smartscape.service", label: "by Service" } },
    { label: "Error Rate", metricKey: "dt.service.request.failure_count", denominatorKey: "dt.service.request.count", aggregation: "sum", type: "ratio", isTraffic: false, displayUnit: "pct", warningThreshold: 5, criticalThreshold: 10, exploreAppPath: "dynatrace.services", dimensionConfig: { dimensions: "dt.smartscape.service", label: "by Service" } },
    { label: "Traffic", metricKey: "dt.service.request.count", aggregation: "sum", isTraffic: true, displayUnit: "count" },
    { label: "Latency", metricKey: "dt.service.request.response_time", aggregation: "avg", isTraffic: false, displayUnit: "ns->ms", warningThreshold: 500, criticalThreshold: 2000, exploreAppPath: "dynatrace.services", dimensionConfig: { dimensions: "dt.smartscape.service", label: "by Service" } },
    { label: "CPU Saturation", metricKey: "dt.host.cpu.usage", aggregation: "avg", isTraffic: false, displayUnit: "pct", warningThreshold: 70, criticalThreshold: 85, exploreAppPath: "dynatrace.infraops", dimensionConfig: { dimensions: "dt.smartscape.host", label: "by Host" } },
    { label: "Memory Saturation", metricKey: "dt.host.memory.usage", aggregation: "avg", isTraffic: false, displayUnit: "pct", warningThreshold: 80, criticalThreshold: 90, exploreAppPath: "dynatrace.infraops", dimensionConfig: { dimensions: "dt.smartscape.host", label: "by Host" } },
  ],
  platform: [
    { label: "CPU Usage", metricKey: "dt.host.cpu.usage", aggregation: "avg", isTraffic: false, displayUnit: "pct", warningThreshold: 70, criticalThreshold: 85, exploreAppPath: "dynatrace.infraops", dimensionConfig: { dimensions: "dt.smartscape.host", label: "by Host" } },
    { label: "Memory Usage", metricKey: "dt.host.memory.usage", aggregation: "avg", isTraffic: false, displayUnit: "pct", warningThreshold: 80, criticalThreshold: 90, exploreAppPath: "dynatrace.infraops", dimensionConfig: { dimensions: "dt.smartscape.host", label: "by Host" } },
    { label: "Disk Usage", metricKey: "dt.host.disk.used.percent", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.host.disk.used.percent), interval:${interval}, from:${from}, to:${to}", drilldownQuery: platformDiskDrilldown("dt.host.disk.used.percent", "avg"), isTraffic: false, displayUnit: "pct", warningThreshold: 80, criticalThreshold: 90, exploreAppPath: "dynatrace.infraops" },
    { label: "Disk Read", metricKey: "dt.host.disk.read_time", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.host.disk.read_time), interval:${interval}, from:${from}, to:${to}", drilldownQuery: platformDiskDrilldown("dt.host.disk.read_time", "avg"), isTraffic: false, displayUnit: "ms", warningThreshold: 50, criticalThreshold: 100, exploreAppPath: "dynatrace.infraops" },
    { label: "Disk Write", metricKey: "dt.host.disk.write_time", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.host.disk.write_time), interval:${interval}, from:${from}, to:${to}", drilldownQuery: platformDiskDrilldown("dt.host.disk.write_time", "avg"), isTraffic: false, displayUnit: "ms", warningThreshold: 50, criticalThreshold: 100, exploreAppPath: "dynatrace.infraops" },
    { label: "Network Bytes Sent", metricKey: "dt.host.net.bytes_tx", aggregation: "sum", type: "dql", dqlQuery: "timeseries value=sum(dt.host.net.bytes_tx), interval:${interval}, from:${from}, to:${to}", drilldownQuery: platformHostDrilldown("dt.host.net.bytes_tx", "sum"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.infraops" },
    { label: "Network Bytes Rec", metricKey: "dt.host.net.bytes_rx", aggregation: "sum", type: "dql", dqlQuery: "timeseries value=sum(dt.host.net.bytes_rx), interval:${interval}, from:${from}, to:${to}", drilldownQuery: platformHostDrilldown("dt.host.net.bytes_rx", "sum"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.infraops" },
    { label: "Process CPU", metricKey: "dt.process.cpu.usage", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.process.cpu.usage), interval:${interval}, from:${from}, to:${to}", drilldownQuery: platformProcessDrilldown("dt.process.cpu.usage", "avg"), isTraffic: false, displayUnit: "pct", warningThreshold: 70, criticalThreshold: 85, exploreAppPath: "dynatrace.infraops" },
    { label: "Process Memory", metricKey: "dt.process.memory.usage", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.process.memory.usage), interval:${interval}, from:${from}, to:${to}", drilldownQuery: platformProcessDrilldown("dt.process.memory.usage", "avg"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.infraops" },
  ],
  dba: [
    { label: "Query Volume", metricKey: "", aggregation: "sum", type: "dql", dqlQuery: DB_QUERY_VOLUME_DQL, drilldownQuery: databaseDrilldown("count()"), ...databaseDetails("value=count()", "count()"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.database.overview" },
    { label: "Avg Query Time", metricKey: "", aggregation: "avg", type: "dql", dqlQuery: DB_AVG_TIME_DQL, drilldownQuery: databaseDrilldown("avg(toDouble(duration) / 1000000.0)"), ...databaseDetails("value=avg(toDouble(duration) / 1000000.0)", "count()"), isTraffic: false, displayUnit: "ms", warningThreshold: 200, criticalThreshold: 1000, exploreAppPath: "dynatrace.distributedtracing" },
    { label: "P99 Query Time", metricKey: "", aggregation: "avg", type: "dql", dqlQuery: DB_P99_TIME_DQL, drilldownQuery: databaseDrilldown("percentile(toDouble(duration) / 1000000.0, 99)"), ...databaseDetails("value=percentile(toDouble(duration) / 1000000.0, 99)", "count()"), isTraffic: false, displayUnit: "ms", warningThreshold: 1000, criticalThreshold: 5000, exploreAppPath: "dynatrace.distributedtracing" },
    { label: "Slow Queries", metricKey: "", aggregation: "sum", type: "dql", dqlQuery: DB_SLOW_QUERIES_DQL, drilldownQuery: databaseDrilldown("countIf(toDouble(duration) > 500000000)"), ...databaseDetails("value=countIf(toDouble(duration) > 500000000)", "countIf(toDouble(duration) > 500000000)"), isTraffic: false, displayUnit: "count", warningThreshold: 10, criticalThreshold: 50, exploreAppPath: "dynatrace.distributedtracing" },
    { label: "DB Errors", metricKey: "", aggregation: "sum", type: "dql", dqlQuery: DB_ERRORS_DQL, drilldownQuery: databaseDrilldown('countIf(otel.status_code == "ERROR")'), ...databaseDetails('value=countIf(otel.status_code == "ERROR")', 'countIf(otel.status_code == "ERROR")'), isTraffic: false, displayUnit: "count", warningThreshold: 5, criticalThreshold: 20, exploreAppPath: "dynatrace.distributedtracing" },
    { label: "N+1 Queries", metricKey: "", aggregation: "sum", type: "dql", dqlQuery: N1_DQL_QUERY, drilldownQuery: DB_N1_DRILLDOWN, ...databaseDetails("repeated=sum(if(aggregation.count > 1, toDouble(aggregation.count), else:0.0)), groups=countIf(aggregation.count > 1)", "", true), isTraffic: false, displayUnit: "count", warningThreshold: 50, criticalThreshold: 100, thresholdBucketHours: 1, exploreAppPath: "my.pattern.problems.app", repoUrl: "https://github.com/TechShady/pattern-problem-app" },
  ],
  digital: [
    { label: "LCP", metricKey: "dt.frontend.web.page.largest_contentful_paint", aggregation: "avg", isTraffic: false, displayUnit: "µs->ms", warningThreshold: 2500, criticalThreshold: 4000, exploreAppPath: "dynatrace.experience.vitals", dimensionConfig: { dimensions: "frontend.name, page.name", label: "by App & Page" } },
    { label: "Duration", metricKey: "dt.frontend.user_action.duration", aggregation: "avg", isTraffic: false, displayUnit: "ms", warningThreshold: 3000, criticalThreshold: 5000, exploreAppPath: "dynatrace.experience.vitals", dimensionConfig: { dimensions: "frontend.name, page.name", label: "by App & Page" } },
    { label: "TTFB", metricKey: "dt.frontend.web.navigation.time_to_first_byte", aggregation: "avg", isTraffic: false, displayUnit: "µs->ms", warningThreshold: 800, criticalThreshold: 1800, exploreAppPath: "dynatrace.experience.vitals", dimensionConfig: { dimensions: "frontend.name, page.name", label: "by App & Page" } },
    { label: "INP", metricKey: "dt.frontend.web.page.interaction_to_next_paint", aggregation: "avg", isTraffic: false, displayUnit: "µs->ms", warningThreshold: 200, criticalThreshold: 500, exploreAppPath: "dynatrace.experience.vitals", dimensionConfig: { dimensions: "frontend.name, page.name", label: "by App & Page" } },
    { label: "CLS", metricKey: "dt.frontend.web.page.cumulative_layout_shift", aggregation: "avg", isTraffic: false, displayUnit: "cls", warningThreshold: 0.1, criticalThreshold: 0.25, exploreAppPath: "dynatrace.experience.vitals", dimensionConfig: { dimensions: "frontend.name, page.name", label: "by App & Page" } },
    { label: "Errors", metricKey: "dt.frontend.error.count", aggregation: "sum", isTraffic: false, displayUnit: "count", warningThreshold: 50, criticalThreshold: 200, exploreAppPath: "dynatrace.error.inspector", dimensionConfig: { dimensions: "frontend.name", label: "by App" } },
    frontendSessionErrorRateMetric("digital"),
    { label: "Requests", metricKey: "dt.frontend.user_action.count", aggregation: "sum", isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.experience.vitals", dimensionConfig: { dimensions: "frontend.name", label: "by App" } },
  ],
  mobile: [
    { ...mobileHeatMetric("Sessions", "count(default:0)", "count()"), isTraffic: true },
    mobileHeatMetric("Errors", "sum(coalesce(error.count, 0), default:0)", "sum(coalesce(error.count, 0))"),
    frontendSessionErrorRateMetric("mobile"),
    mobileHeatMetric("Crashes", "countIf(error.has_crash == true, default:0)", "countIf(error.has_crash == true)"),
    mobileHeatMetric("Crash Rate", "avg(sessionRate, default:0)", "avg(sessionRate)", "coalesce(error.has_crash, false)"),
    {
      label: "Cold Start",
      metricKey: "dt.frontend.mobile.app_start.duration",
      aggregation: "avg" as const,
      type: "dql" as const,
      isTraffic: false,
      displayUnit: "ms",
      warningThreshold: 2000,
      criticalThreshold: 5000,
      dimensionConfig: { dimensions: "frontend.name", label: "by App" },
      exploreAppPath: "my.mobile.navigation.app",
      drilldownLinkTemplate: `my.mobile.navigation.app/?app=\${row}`,
      dqlQuery: `timeseries value=percentile(dt.frontend.mobile.app_start.duration, 75), interval:\${interval}, from:\${from}, to:\${to}, filter:(app_start.type == "cold")`,
      drilldownQuery: `timeseries value=percentile(dt.frontend.mobile.app_start.duration, 75, scalar:true), from:\${from}, to:\${to}, by:{dt.smartscape.frontend}, filter:(app_start.type == "cold" and isNotNull(dt.smartscape.frontend))
| fieldsAdd displayName=coalesce(getNodeName(dt.smartscape.frontend), toString(dt.smartscape.frontend)), value=toDouble(value)
| filter isNotNull(displayName) and isNotNull(value)
| sort value desc
| limit 50
| fieldsKeep displayName, value`,
      drilldownHistoryQuery: `timeseries value=percentile(dt.frontend.mobile.app_start.duration, 75), interval:\${interval}, from:\${from}, to:\${to}, by:{dt.smartscape.frontend}, filter:(app_start.type == "cold" and isNotNull(dt.smartscape.frontend))
| fieldsAdd appName=coalesce(getNodeName(dt.smartscape.frontend), toString(dt.smartscape.frontend))
| filter appName == \${row}
| fieldsKeep timeframe, value`,
      drilldownDimensionQuery: `fetch user.sessions, from:\${from}, to:\${to}
| filter dt.rum.application.type == "mobile"
| expand frontend.name
| filter frontend.name == \${row}
| summarize value=count(), by:{country=geo.country.name, os=os.name}
| filter isNotNull(value)`,
      drilldownDimensionFirstLabel: "Country",
      drilldownDimensionSecondLabel: "Operating system",
      drilldownDimensionDisplayUnit: "count",
    },
  ],
  network: [
    { label: "Bytes Sent", metricKey: "dt.process.network.bytes_tx", aggregation: "sum", type: "dql", dqlQuery: "timeseries value=sum(dt.process.network.bytes_tx), interval:${interval}, from:${from}, to:${to}", drilldownQuery: networkDrilldown("dt.process.network.bytes_tx"), ...networkDetails("dt.process.network.bytes_tx"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.infraops/explorer/Network" },
    { label: "Bytes Received", metricKey: "dt.process.network.bytes_rx", aggregation: "sum", type: "dql", dqlQuery: "timeseries value=sum(dt.process.network.bytes_rx), interval:${interval}, from:${from}, to:${to}", drilldownQuery: networkDrilldown("dt.process.network.bytes_rx"), ...networkDetails("dt.process.network.bytes_rx"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.infraops/explorer/Network" },
    { label: "Packets Sent", metricKey: "dt.process.network.packets.tx", aggregation: "sum", type: "dql", dqlQuery: "timeseries value=sum(dt.process.network.packets.tx), interval:${interval}, from:${from}, to:${to}", drilldownQuery: networkDrilldown("dt.process.network.packets.tx"), ...networkDetails("dt.process.network.packets.tx"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.infraops/explorer/Network" },
    { label: "Packets Received", metricKey: "dt.process.network.packets.rx", aggregation: "sum", type: "dql", dqlQuery: "timeseries value=sum(dt.process.network.packets.rx), interval:${interval}, from:${from}, to:${to}", drilldownQuery: networkDrilldown("dt.process.network.packets.rx"), ...networkDetails("dt.process.network.packets.rx"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.infraops/explorer/Network" },
    { label: "Retransmissions", metricKey: "dt.process.network.packets.re_tx", aggregation: "sum", type: "dql", dqlQuery: "timeseries value=sum(dt.process.network.packets.re_tx), interval:${interval}, from:${from}, to:${to}", drilldownQuery: networkDrilldown("dt.process.network.packets.re_tx"), ...networkDetails("dt.process.network.packets.re_tx"), isTraffic: false, displayUnit: "count", warningThreshold: 50, criticalThreshold: 200, exploreAppPath: "dynatrace.infraops/explorer/Network" },
  ],
  k8s: [
    { label: "Container CPU Usage", metricKey: "dt.kubernetes.container.cpu_usage", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.kubernetes.container.cpu_usage), interval:${interval}, from:${from}, to:${to}", drilldownQuery: k8sNamespaceDrilldown("dt.kubernetes.container.cpu_usage", "avg"), isTraffic: false, displayUnit: "pct", warningThreshold: 80, criticalThreshold: 95, exploreAppPath: "dynatrace.kubernetes" },
    { label: "Container CPU Throttled", metricKey: "dt.kubernetes.container.cpu_throttled", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.kubernetes.container.cpu_throttled), interval:${interval}, from:${from}, to:${to}", drilldownQuery: k8sNamespaceDrilldown("dt.kubernetes.container.cpu_throttled", "avg"), isTraffic: false, displayUnit: "pct", warningThreshold: 50, criticalThreshold: 80, exploreAppPath: "dynatrace.kubernetes" },
    { label: "Container CPU Requests", metricKey: "dt.kubernetes.container.requests_cpu", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.kubernetes.container.requests_cpu), interval:${interval}, from:${from}, to:${to}", drilldownQuery: k8sNamespaceDrilldown("dt.kubernetes.container.requests_cpu", "avg"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.kubernetes" },
    { label: "Container CPU Limits", metricKey: "dt.kubernetes.container.limits_cpu", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.kubernetes.container.limits_cpu), interval:${interval}, from:${from}, to:${to}", drilldownQuery: k8sNamespaceDrilldown("dt.kubernetes.container.limits_cpu", "avg"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.kubernetes" },
    { label: "Container CPU Alloc", metricKey: "dt.kubernetes.node.cpu_allocatable", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.kubernetes.node.cpu_allocatable), interval:${interval}, from:${from}, to:${to}", drilldownQuery: k8sNodeDrilldown("dt.kubernetes.node.cpu_allocatable", "avg"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.kubernetes" },
    { label: "Container Memory", metricKey: "dt.kubernetes.container.memory_working_set", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.kubernetes.container.memory_working_set), interval:${interval}, from:${from}, to:${to}", drilldownQuery: k8sNamespaceDrilldown("dt.kubernetes.container.memory_working_set", "avg"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.kubernetes" },
    { label: "Container Memory Requests", metricKey: "dt.kubernetes.container.requests_memory", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.kubernetes.container.requests_memory), interval:${interval}, from:${from}, to:${to}", drilldownQuery: k8sNamespaceDrilldown("dt.kubernetes.container.requests_memory", "avg"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.kubernetes" },
    { label: "Container Memory Limits", metricKey: "dt.kubernetes.container.limits_memory", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.kubernetes.container.limits_memory), interval:${interval}, from:${from}, to:${to}", drilldownQuery: k8sNamespaceDrilldown("dt.kubernetes.container.limits_memory", "avg"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.kubernetes" },
    { label: "Container Memory Alloc", metricKey: "dt.kubernetes.node.memory_allocatable", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.kubernetes.node.memory_allocatable), interval:${interval}, from:${from}, to:${to}", drilldownQuery: k8sNodeDrilldown("dt.kubernetes.node.memory_allocatable", "avg"), isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.kubernetes" },
    { label: "OOMKill Events", metricKey: "dt.kubernetes.container.oom_kills", aggregation: "sum", type: "dql", dqlQuery: "timeseries value=sum(dt.kubernetes.container.oom_kills), interval:${interval}, from:${from}, to:${to}", drilldownQuery: `timeseries value=sum(dt.kubernetes.container.oom_kills, scalar:true), from:\${from}, to:\${to}, by:{k8s.namespace.name, k8s.pod.name}\n| filter isNotNull(k8s.namespace.name) and isNotNull(k8s.pod.name) and isNotNull(value)\n| fields displayName=concat(toString(k8s.namespace.name), " / ", toString(k8s.pod.name)), value\n| sort value desc\n| limit 50`, isTraffic: false, displayUnit: "count", warningThreshold: 1, criticalThreshold: 3, exploreAppPath: "dynatrace.kubernetes" },
  ],
  security: [],
  devops: [
    { label: "Error Count", metricKey: "dt.service.request.failure_count", aggregation: "sum", isTraffic: false, displayUnit: "count", warningThreshold: 50, criticalThreshold: 200, exploreAppPath: "dynatrace.services" },
    { label: "Response Time", metricKey: "dt.service.request.response_time", aggregation: "avg", isTraffic: false, displayUnit: "ns->ms", warningThreshold: 500, criticalThreshold: 2000, exploreAppPath: "dynatrace.distributedtracing" },
    { label: "Request Volume", metricKey: "dt.service.request.count", aggregation: "sum", isTraffic: true, displayUnit: "count", exploreAppPath: "dynatrace.services" },
    { label: "Error Rate", metricKey: "dt.service.request.failure_count", denominatorKey: "dt.service.request.count", aggregation: "sum", type: "ratio", isTraffic: false, displayUnit: "pct", warningThreshold: 5, criticalThreshold: 10, exploreAppPath: "dynatrace.services" },
    { label: "CPU Usage", metricKey: "dt.host.cpu.usage", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.host.cpu.usage), interval:${interval}, from:${from}, to:${to}", isTraffic: false, displayUnit: "pct", warningThreshold: 70, criticalThreshold: 85, exploreAppPath: "dynatrace.infraops" },
    { label: "Memory Usage", metricKey: "dt.host.memory.usage", aggregation: "avg", type: "dql", dqlQuery: "timeseries value=avg(dt.host.memory.usage), interval:${interval}, from:${from}, to:${to}", isTraffic: false, displayUnit: "pct", warningThreshold: 80, criticalThreshold: 90, exploreAppPath: "dynatrace.infraops" },
    { label: "Log Errors", metricKey: "", aggregation: "sum", type: "dql", dqlQuery: "fetch logs, from:${from}, to:${to}\n| filter status == \"ERROR\" or status == \"FATAL\"\n| makeTimeseries value=count(), interval:${interval}", isTraffic: false, displayUnit: "count", warningThreshold: 20, criticalThreshold: 100, exploreAppPath: "dynatrace.logs" },
  ],
};

export function isBuiltInRowQuery(metric: HeatMetricConfig, persona: "dba" | "network"): boolean {
  return DEFAULT_HEAT_METRICS[persona].some(item => item.label === metric.label
    && item.metricKey === metric.metricKey && item.drilldownQuery === metric.drilldownQuery);
}

export const FRONTEND_CHART_DIMENSIONS = { firstField: "geo.country.iso_code", secondField: "browser.name" } as const;

function withChartDefaults(metric: HeatMetricConfig): HeatMetricConfig {
  if (metric.type === "dql" || metric.dqlQuery?.trim()) return metric;
  const defaults = /^(dt\.frontend\.|dt\.rum\.)/.test(metric.metricKey)
    ? { ...FRONTEND_CHART_DIMENSIONS, firstLabel: "Country", secondLabel: "Browser" }
    : ["dt.service.request.count", "dt.service.request.failure_count", "dt.service.request.response_time"].includes(metric.metricKey)
      ? { firstField: "endpoint.name", secondField: "http.request.method", firstLabel: "Endpoint", secondLabel: "HTTP method" }
      : ["dt.host.cpu.usage", "dt.host.memory.usage"].includes(metric.metricKey)
        ? { firstField: "host.name", secondField: "dt.host_group.id", firstLabel: "Host", secondLabel: "Host group" }
        : undefined;
  if (!defaults) return metric;
  const firstField = metric.drilldownDimensionFirstField ?? defaults.firstField;
  const secondField = metric.drilldownDimensionSecondField ?? defaults.secondField;
  return {
    ...metric,
    drilldownDimensionFirstField: firstField,
    drilldownDimensionSecondField: secondField,
    drilldownDimensionFirstLabel: metric.drilldownDimensionFirstLabel ?? (firstField === defaults.firstField ? defaults.firstLabel : undefined),
    drilldownDimensionSecondLabel: metric.drilldownDimensionSecondLabel ?? (secondField === defaults.secondField ? defaults.secondLabel : undefined),
  };
}

function isLegacyMobileErrorRateQuery(query: string | undefined): boolean {
  const text = query ?? "";
  return (/fetch user\.events/i.test(text)
      && /characteristics\.has_error\s*==\s*true/.test(text)
      && (/100\.0\s*\/\s*toDouble\(events\[\]\)/.test(text)
        || /numerator\s*=\s*countIf\s*\(\s*characteristics\.has_error\s*==\s*true\s*\)/i.test(text)))
    || (/fetch user\.sessions/i.test(text)
      && ((/sessionRate\s*=\s*if\s*\(\s*coalesce\s*\(\s*error\.count\s*,\s*0\s*\)\s*>\s*0\s*,\s*100\.0/i.test(text)
        && /(?:makeTimeseries|summarize)\s+value\s*=\s*avg\s*\(\s*sessionRate/i.test(text))
        || /numerator\s*=\s*countIf\s*\(\s*coalesce\s*\(\s*error\.count\s*,\s*0\s*\)\s*>\s*0\s*\)/i.test(text)))
    || (/sum\s*\(\s*dt\.frontend\.error\.count\s*,\s*rate\s*:\s*1m/i.test(text)
      && (!/dt\.frontend\.session\.active\.estimated_count/i.test(text) || /\*\s*1000\.0/.test(text)));
}

function isLegacyDigitalErrorRateQuery(query: string | undefined): boolean {
  return /fetch user\.events/i.test(query ?? "") && /__errorCount/.test(query ?? "")
    && /characteristics\.has_page_summary/.test(query ?? "");
}

export function hasLegacyDigitalErrorRateThresholds(metrics?: HeatMetricConfig[]): boolean {
  return metrics?.some(metric => metric.label === "Error Rate"
    && isLegacyDigitalErrorRateQuery(metric.dqlQuery)
    && (metric.warningThreshold !== undefined || metric.criticalThreshold !== undefined)) ?? false;
}

function migrateFrontendErrorRate(metric: HeatMetricConfig, persona: "digital" | "mobile"): HeatMetricConfig {
  const def = DEFAULT_HEAT_METRICS[persona].find(item => item.label === SESSION_ERROR_RATE_LABEL);
  const legacyQuery = persona === "mobile" ? isLegacyMobileErrorRateQuery : isLegacyDigitalErrorRateQuery;
  if (!def || metric.label !== "Error Rate"
    || (!legacyQuery(metric.dqlQuery) && metric.dqlQuery !== def.dqlQuery)
    || (!legacyQuery(metric.dqlQuery) && !legacyQuery(metric.drilldownQuery))) return metric;
  const wasPerThousand = persona === "mobile" && /\*\s*1000\.0/.test(metric.dqlQuery ?? "");
  const legacyMobileDimensions = `fetch user.events, from:\${from}, to:\${to}
| filter dt.rum.application.type == "mobile"
| filter frontend.name == \${row}
| filter characteristics.has_error == true
| summarize value=count(), by:{country=geo.country.name, os=os.name}
| sort value desc`;
  const threshold = (value: number | undefined) => wasPerThousand && value !== undefined ? value / 1000 : undefined;
  return {
    ...metric,
    label: def.label,
    metricKey: def.metricKey, denominatorKey: def.denominatorKey, type: def.type, dqlQuery: def.dqlQuery,
    aggregation: def.aggregation, isTraffic: def.isTraffic, displayUnit: def.displayUnit,
    displaySuffix: def.displaySuffix,
    warningThreshold: threshold(metric.warningThreshold), criticalThreshold: threshold(metric.criticalThreshold),
    drilldownQuery: !metric.drilldownQuery || legacyQuery(metric.drilldownQuery) ? def.drilldownQuery : metric.drilldownQuery,
    drilldownHistoryQuery: !metric.drilldownHistoryQuery || legacyQuery(metric.drilldownHistoryQuery) ? def.drilldownHistoryQuery : metric.drilldownHistoryQuery,
    drilldownDimensionQuery: !metric.drilldownDimensionQuery || legacyQuery(metric.drilldownDimensionQuery) || (persona === "mobile" && metric.drilldownDimensionQuery === legacyMobileDimensions) ? def.drilldownDimensionQuery : metric.drilldownDimensionQuery,
  };
}

export function resolvePersonaHeatMetrics(persona: PersonaId, saved?: HeatMetricConfig[], basePersona?: PersonaId): HeatMetricConfig[] {
  const defaults = DEFAULT_HEAT_METRICS[persona] ?? [];
  if (!saved) return defaults.map(withChartDefaults);
  const behavior = basePersona ?? persona;
  const savedMetrics = behavior === "mobile" || behavior === "digital"
    ? saved.map(metric => migrateFrontendErrorRate(metric, behavior))
    : saved;
  const savedByLabel = new Map(savedMetrics.map(metric => [metric.label, metric]));
  const defaultLabels = new Set(defaults.map(metric => metric.label));
  const builtIn = defaults.map(def => {
    const metric = savedByLabel.get(def.label);
    if (!metric) return def;
    const personaRowDefaults = persona === "dba" || persona === "network";
    const legacyNetworkQuery = persona === "network" && def.drilldownQuery
      ? def.drilldownQuery.replace(", entityId=toString(dt.smartscape.host), value", ", value")
      : undefined;
    const defaultRows = personaRowDefaults && (metric.drilldownQuery === undefined || metric.drilldownQuery === def.drilldownQuery || (legacyNetworkQuery !== undefined && metric.drilldownQuery === legacyNetworkQuery));
    const defaultDimensions = defaultRows && (metric.drilldownDimensionQuery === undefined || metric.drilldownDimensionQuery === def.drilldownDimensionQuery);
    return {
      ...metric,
      metricKey: def.metricKey,
      denominatorKey: def.denominatorKey,
      type: def.type,
      dqlQuery: def.dqlQuery,
      aggregation: def.aggregation,
      isTraffic: def.isTraffic,
      displayUnit: def.displayUnit,
      ...(personaRowDefaults ? {
        drilldownQuery: defaultRows ? def.drilldownQuery : metric.drilldownQuery,
        drilldownHistoryQuery: metric.drilldownHistoryQuery ?? (defaultRows ? def.drilldownHistoryQuery : undefined),
        drilldownDimensionQuery: metric.drilldownDimensionQuery ?? (defaultRows ? def.drilldownDimensionQuery : undefined),
        drilldownDimensionFirstLabel: metric.drilldownDimensionFirstLabel ?? (defaultDimensions ? def.drilldownDimensionFirstLabel : undefined),
        drilldownDimensionSecondLabel: metric.drilldownDimensionSecondLabel ?? (defaultDimensions ? def.drilldownDimensionSecondLabel : undefined),
        drilldownDimensionDisplayUnit: metric.drilldownDimensionDisplayUnit ?? (defaultDimensions ? def.drilldownDimensionDisplayUnit : undefined),
      } : {}),
      displaySuffix: metric.displaySuffix ?? def.displaySuffix,
      warningThreshold: metric.warningThreshold ?? def.warningThreshold,
      criticalThreshold: metric.criticalThreshold ?? def.criticalThreshold,
      exploreAppPath: metric.exploreAppPath ?? def.exploreAppPath,
      drilldownLinkTemplate: metric.drilldownLinkTemplate ?? def.drilldownLinkTemplate,
      repoUrl: metric.repoUrl ?? def.repoUrl,
      dimensionConfig: metric.dimensionConfig ?? (personaRowDefaults && !defaultRows ? undefined : def.dimensionConfig),
    };
  });
  return [...builtIn, ...savedMetrics.filter(metric => !defaultLabels.has(metric.label))].map(withChartDefaults);
}

/** Dimension presets for different metric types */
export const DIMENSION_PRESETS: Record<string, DimensionConfig[]> = {
  // Service metrics
  "dt.service.request.failure_count": [
    { dimensions: "dt.smartscape.service", label: "by Service" },
  ],
  "dt.service.request.response_time": [
    { dimensions: "dt.smartscape.service", label: "by Service" },
  ],
  "dt.service.request.count": [
    { dimensions: "dt.smartscape.service", label: "by Service" },
  ],
  
  // Frontend/RUM metrics
  "dt.frontend.web.page.largest_contentful_paint": [
    { dimensions: "frontend.name, page.name", label: "by App & Page" },
    { dimensions: "frontend.name", label: "by App" },
  ],
  "dt.frontend.web.page.first_contentful_paint": [
    { dimensions: "frontend.name, page.name", label: "by App & Page" },
    { dimensions: "frontend.name", label: "by App" },
  ],
  "dt.frontend.web.page.interaction_to_next_paint": [
    { dimensions: "frontend.name, page.name", label: "by App & Page" },
    { dimensions: "frontend.name", label: "by App" },
  ],
  "dt.frontend.web.navigation.time_to_first_byte": [
    { dimensions: "frontend.name, page.name", label: "by App & Page" },
    { dimensions: "frontend.name", label: "by App" },
  ],
  "dt.frontend.user_action.duration": [
    { dimensions: "frontend.name, page.name", label: "by App & Page" },
    { dimensions: "frontend.name", label: "by App" },
  ],
  "dt.frontend.web.page.cumulative_layout_shift": [
    { dimensions: "frontend.name, page.name", label: "by App & Page" },
    { dimensions: "frontend.name", label: "by App" },
  ],
  "dt.frontend.error.count": [
    { dimensions: "frontend.name", label: "by App" },
    { dimensions: "frontend.name, page.name", label: "by App & Page" },
  ],
  "dt.frontend.user_action.count": [
    { dimensions: "frontend.name", label: "by App" },
    { dimensions: "frontend.name, page.name", label: "by App & Page" },
  ],
  
  // Host metrics
  "dt.host.cpu.usage": [
    { dimensions: "dt.smartscape.host", label: "by Host" },
    { dimensions: "dt.smartscape.host, host.os", label: "by Host & OS" },
  ],
  "dt.host.memory.usage": [
    { dimensions: "dt.smartscape.host", label: "by Host" },
    { dimensions: "dt.smartscape.host, host.os", label: "by Host & OS" },
  ],
  
  // Network metrics
  "dt.process.network.bytes_tx": [
    { dimensions: "dt.smartscape.host", label: "by Host" },
    { dimensions: "process.name, dt.smartscape.host", label: "by Process & Host" },
  ],
  "dt.process.network.bytes_rx": [
    { dimensions: "dt.smartscape.host", label: "by Host" },
    { dimensions: "process.name, dt.smartscape.host", label: "by Process & Host" },
  ],
  
  // Kubernetes metrics
  "dt.kubernetes.container.cpu_usage": [
    { dimensions: "k8s.cluster.name, k8s.namespace.name", label: "by Cluster & Namespace" },
    { dimensions: "k8s.cluster.name, k8s.namespace.name, k8s.pod.name", label: "by Cluster & Namespace & Pod" },
  ],
  "dt.kubernetes.container.memory_working_set": [
    { dimensions: "k8s.cluster.name, k8s.namespace.name", label: "by Cluster & Namespace" },
    { dimensions: "k8s.cluster.name, k8s.namespace.name, k8s.pod.name", label: "by Cluster & Namespace & Pod" },
  ],
};

export const DEFAULT_THRESHOLDS: ThresholdConfig = {
  errorRateRedPct: 5,
  errorRateYellowPct: 1,
  responseTimeRedMs: 2000,
  responseTimeYellowMs: 500,
  logErrorsRedCount: 100,
  logErrorsYellowCount: 20,
  problemsRed: 3,
  problemsYellow: 1,
  sloViolationsRed: 2,
  sloViolationsYellow: 1,
  cpuRedPct: 85,
  cpuYellowPct: 70,
  memRedPct: 90,
  memYellowPct: 80,
  podRestartsRed: 10,
  podRestartsYellow: 3,
  vulnCriticalRed: 1,
  vulnHighRed: 10,
  vulnHighYellow: 3,
  attacksRed: 1,
  attacksYellow: 0,
  dbRtRedMs: 1000,
  dbRtYellowMs: 300,
  networkErrorsRed: 100,
  networkErrorsYellow: 10,
  sessionErrorRateRedPct: 3,
  sessionErrorRateYellowPct: 0.5,
  lcpRedMs: 4000,
  lcpYellowMs: 2500,
  deploymentFailuresRed: 2,
  deploymentFailuresYellow: 1,
};

export const REFRESH_OPTIONS = [
  { label: "Off", value: 0 },
  { label: "30s", value: 30000 },
  { label: "1m", value: 60000 },
  { label: "5m", value: 300000 },
];
