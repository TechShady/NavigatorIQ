import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { DqlQueryParamsProvider, useDql, useAppState, useSetAppState, useUserAppState, useSetUserAppState } from "@dynatrace-sdk/react-hooks";
import { queryExecutionClient } from "@dynatrace-sdk/client-query";
import type { FilterSegments } from "@dynatrace-sdk/client-query";
import { SegmentsProvider, SegmentSelector, TimeframeSelector, useSegments } from "@dynatrace/strato-components/filters";
import type { Timeframe } from "@dynatrace/strato-components/core";
import type { PersonaId, SavedSettings, AssessmentItem, AllQueryResults } from "../types";
import { getTimeframeInfo, intervalMilliseconds, WARNING_DURATION_MS } from "../timeframe";
import type { TimeframeSelection } from "../timeframe";
import {
  NOOP_QUERY,
  APP_VERSION,
  IQ_WHATS_NEW,
  resolvePersonaHeatMetrics,
  hasLegacyDigitalErrorRateThresholds,
  availablePersonas,
} from "../constants";
import {
  serviceHealthQuery, parseServiceHealth,
  logErrorsQuery, parseLogErrors,
  hostHealthQuery, parseHostHealth,
  k8sQuery, parseK8s,
  securityQuery, attacksQuery, parseSecurity,
  databaseQuery, parseDatabase,
  networkQuery, networkErrorsQuery, parseNetwork,
  digitalExpQuery, syntheticQuery, parseDigitalExp,
  deploymentQuery, workflowQuery, parseDeployments,
  deploymentTimelineQuery, parseDeploymentTimeline,
  davisProblemsQuery, parseDavisProblems,
  davisProblemsRawQuery, parseDavisProblemsTimeseries,
  digitalTimelapseQuery, parseDigitalTimelapse,
  platformTimelineQuery, parsePlatformTimeline,
  securityTimelapseQuery, parseSecurityTimelapse,
  buildCustomHeatQuery, parseCustomHeat, buildDqlHeatQuery, parseDqlHeatResult, parseMetricTimeline, scopeDigitalMetrics, scopeMobileMetrics, isFrontendSessionErrorRateQuery,
} from "../queries";
import type { DavisProblemsResult } from "../queries";
import { computeAssessment, computeHeat } from "../intelligence";
import type { CustomHeatMetric } from "../intelligence";
import { PersonaPickerModal } from "../components/PersonaPickerModal";
import { PersonaHealthProbe } from "../components/PersonaHealthProbe";
import { PersonaHealthIndicator } from "../components/PersonaHealthIndicator";
import type { PersonaHealthStatus } from "../components/PersonaHealthProbe";
import { SettingsPanel } from "../components/SettingsPanel";
import { WatchpointProvider } from "../components/WatchpointContext";
import { AssessmentPanel } from "../components/AssessmentPanel";
import { ForecastModal } from "../components/ForecastModal";
import { HelpModal } from "../components/HelpModal";
import { AutomateModal } from "../components/AutomateModal";
import { fetchDeepDiveSeriesRange } from "../components/DeepDiveData";
import { SegmentQueryProvider, useDetailQuery } from "../components/SegmentQueryContext";
import { DTIntelligenceContext, DTIntelligenceButton, useDTIntelligence, buildDTPromptNavigatorIQ } from "../components/DynatraceIntelligence";
import { EasterEgg } from "../components/EasterEgg";
import "./NavigatorIQ.css";

const SHARED_SETTINGS_KEY = "iq-settings-v1";    // shared persona definitions and settings
const USER_SETTINGS_KEY = "iq-user-settings-v1";  // per-user (personas + global)
const HEALTH_HISTORY_KEY = "iq-health-v1";         // per-user health score history (all personas)
const EMPTY_SETTINGS: SavedSettings = { personas: {}, global: {} };
const EMPTY_RESULTS: AllQueryResults = { serviceHealth: null, logErrors: null, hostHealth: null, k8s: null, security: null, database: null, network: null, digitalExp: null, deployments: null, digitalTimelapse: null, platformTimeline: null, securityTimelapse: null };

interface HealthReading { score: number; ts: number; }
type HealthHistory = Partial<Record<string, HealthReading[]>>;

function parseSettings(raw: string | undefined): SavedSettings {
  if (!raw) return EMPTY_SETTINGS;
  try { return JSON.parse(raw); } catch { return EMPTY_SETTINGS; }
}

// Appending a harmless comment forces useDql to re-run when refreshSeed changes.
// DQL supports // single-line comments.
function withSeed(query: string, seed: number): string {
  return seed > 0 ? `${query}\n// r:${seed}` : query;
}

type DqlRecord = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function recs(r: any): DqlRecord[] | undefined {
  return r?.data?.records;
}

export function NavigatorIQ() {
  return <SegmentsProvider><SegmentScope /></SegmentsProvider>;
}

function SegmentScope() {
  const { segments } = useSegments();
  const key = JSON.stringify(segments);
  const snapshot = useMemo<FilterSegments>(() => JSON.parse(key), [key]);
  const [selectedPersona, setPersona] = useState<PersonaId>("developer");
  const [timeframe, setTimeframe] = useState<TimeframeSelection>({ from: "now()-2h", to: "now()" });
  const [pickerDismissed, setPickerDismissed] = useState(false);
  return <DqlQueryParamsProvider filterSegments={snapshot.length ? snapshot : undefined}>
    <SegmentQueryProvider segments={snapshot}>
      <NavigatorIQContent key={key} segments={snapshot} selectedPersona={selectedPersona} setPersona={setPersona} timeframe={timeframe} setTimeframe={setTimeframe} pickerDismissed={pickerDismissed} dismissPicker={() => setPickerDismissed(true)} />
    </SegmentQueryProvider>
  </DqlQueryParamsProvider>;
}

function NavigatorIQContent({ segments, selectedPersona, setPersona, timeframe, setTimeframe, pickerDismissed, dismissPicker }: {
  segments: FilterSegments;
  selectedPersona: PersonaId;
  setPersona: React.Dispatch<React.SetStateAction<PersonaId>>;
  timeframe: TimeframeSelection;
  setTimeframe: React.Dispatch<React.SetStateAction<TimeframeSelection>>;
  pickerDismissed: boolean;
  dismissPicker: () => void;
}) {
  const executeDetail = useDetailQuery();
  // ─── Active persona & tab ───────────────────────────────────────────────
  const [refreshSeed, setRefreshSeed] = useState(0);
  const [timeframeError, setTimeframeError] = useState("");
  const [selectorRevision, setSelectorRevision] = useState(0);
  // A new value object tells Strato to restore its internal state after a rejected selection.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const selectorValue = useMemo(() => ({ ...timeframe }), [timeframe, selectorRevision]);
  const [pendingRange, setPendingRange] = useState<{ kind: "selection"; value: TimeframeSelection } | { kind: "zoom"; from: string; to: string } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [automateOpen, setAutomateOpen] = useState(false);
  const [dtOpen, setDtOpen] = useState(false);
  const [forecastItem, setForecastItem] = useState<AssessmentItem | null>(null);
  const [globalHotspotPending, setGlobalHotspotPending] = useState(false);
  const [ghsOriginalPersona, setGhsOriginalPersona] = useState<typeof persona | null>(null);
  // ─── Settings: per-user (personas + global) + shared (customPersonas) ──
  const sharedState = useAppState({ key: SHARED_SETTINGS_KEY });
  const userState = useUserAppState({ key: USER_SETTINGS_KEY });
  const healthHistoryState = useUserAppState({ key: HEALTH_HISTORY_KEY });
  const { execute: saveSharedRaw } = useSetAppState();
  const { execute: saveUserRaw } = useSetUserAppState();
  const { execute: saveHealthRaw } = useSetUserAppState();
  const [localSettings, setLocalSettings] = useState<SavedSettings | null>(null);
  const [settingsSaveError, setSettingsSaveError] = useState("");
  const settings = useMemo(() => {
    if (localSettings) return localSettings;
    const shared = parseSettings(sharedState.data?.value as string | undefined);
    const user = parseSettings(userState.data?.value as string | undefined);
    // Migration: if user key is empty, pull personas+global from old shared key
    const hasUserData = Object.keys(user.personas).length > 0 || !!user.global?.defaultPersona || !!user.global?.healthScoreThresholds || !!user.global?.ftrPills;
    const userPart = hasUserData ? user : { personas: shared.personas ?? {}, global: shared.global ?? {} };
    return {
      ...userPart,
      personas: { ...shared.sharedPersonaSettings, ...userPart.personas },
      customPersonas: shared.customPersonas,
      personaLabels: shared.personaLabels,
      sharedPersonaSettings: shared.sharedPersonaSettings,
      deletedBuiltInPersonas: shared.deletedBuiltInPersonas,
    };
  }, [localSettings, sharedState.data?.value, userState.data?.value]);

  const handleSaveSettings = useCallback(async (s: SavedSettings) => {
    const shared = { customPersonas: s.customPersonas, personaLabels: s.personaLabels, sharedPersonaSettings: s.sharedPersonaSettings, deletedBuiltInPersonas: s.deletedBuiltInPersonas };
    const previousShared = { customPersonas: settings.customPersonas, personaLabels: settings.personaLabels, sharedPersonaSettings: settings.sharedPersonaSettings, deletedBuiltInPersonas: settings.deletedBuiltInPersonas };
    await saveUserRaw({ key: USER_SETTINGS_KEY, body: { value: JSON.stringify({ personas: s.personas, global: s.global }) } });
    if (JSON.stringify(shared) !== JSON.stringify(previousShared)) {
      await saveSharedRaw({ key: SHARED_SETTINGS_KEY, body: { value: JSON.stringify(shared) } });
    }
    setLocalSettings(s);
    setSettingsSaveError("");
  }, [saveUserRaw, saveSharedRaw, settings]);
  const allPersonas = useMemo(() => availablePersonas(settings), [settings.customPersonas, settings.personaLabels, settings.deletedBuiltInPersonas]);
  const persona = allPersonas.some(p => p.id === selectedPersona) ? selectedPersona : allPersonas[0].id;
  useEffect(() => {
    if (selectedPersona !== persona) setPersona(persona);
  }, [persona, selectedPersona]);

  // ─── Auto-refresh ───────────────────────────────────────────────────────
  const refreshMs = settings.global?.refreshIntervalMs ?? 0;
  useEffect(() => {
    if (!refreshMs) return;
    const id = setInterval(() => setRefreshSeed((s) => s + 1), refreshMs);
    return () => clearInterval(id);
  }, [refreshMs]);

  // ─── Zoom: custom time window from drag-select on heat strip ───────────
  const [zoom, setZoom] = useState<{ from: string; to: string; interval: string; label: string } | null>(null);

  const applyZoomRange = useCallback((fromIso: string, toIso: string) => {
    const interval = getTimeframeInfo({ from: fromIso, to: toIso }).interval;
    const fmt = (iso: string) => {
      const d = new Date(iso);
      return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    setZoom({ from: fromIso, to: toIso, interval, label: `${fmt(fromIso)} → ${fmt(toIso)}` });
    setRefreshSeed((s) => s + 1);
  }, []);
  const handleZoomRange = useCallback((fromIso: string, toIso: string) => {
    if (Date.parse(toIso) - Date.parse(fromIso) > WARNING_DURATION_MS) {
      setPendingRange({ kind: "zoom", from: fromIso, to: toIso });
      return;
    }
    applyZoomRange(fromIso, toIso);
  }, [applyZoomRange]);

  // ─── Timeframe info for current & previous period ───────────────────────
  // Re-resolve relative ranges on refresh.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const baseTf = useMemo(() => getTimeframeInfo(timeframe), [timeframe, refreshSeed]);
  const tf = useMemo(() => zoom ? getTimeframeInfo({ from: zoom.from, to: zoom.to }) : baseTf, [baseTf, zoom]);
  const isTabLoaded = true;

  const handleTimeframeChange = (value: Timeframe | null) => {
    if (!value?.from || !value.to) {
      setTimeframeError("Select both a start and an end for the timeframe.");
      setSelectorRevision(revision => revision + 1);
      return;
    }
    let duration = Date.parse(value.to.absoluteDate) - Date.parse(value.from.absoluteDate);
    const next = { from: value.from.value, to: value.to.value };
    try {
      if (!Number.isFinite(duration) || duration <= 0) throw new Error("Select a valid timeframe with an end after its start.");
      const resolved = getTimeframeInfo(next);
      duration = Math.max(duration, Date.parse(resolved.to.slice(1, -1)) - Date.parse(resolved.from.slice(1, -1)));
    } catch (error) {
      setTimeframeError(error instanceof Error ? error.message : "Invalid timeframe.");
      setSelectorRevision(revision => revision + 1);
      return;
    }
    if (duration > WARNING_DURATION_MS) {
      setSelectorRevision(revision => revision + 1);
      setPendingRange({ kind: "selection", value: next });
      return;
    }
    setTimeframeError("");
    setTimeframe(next);
    setZoom(null);
  };

  // Effective timeframe: zoom overrides tab when active
  const effectiveFrom = tf.from;
  const effectiveTo = tf.to;
  const effectiveInterval = zoom?.interval ?? tf.interval;

  const personaSettings = settings.personas[persona];
  const personaBehavior = settings.customPersonas?.find((p) => p.id === persona)?.basePersonaId ?? persona;
  const appName = ["digital", "mobile"].includes(personaBehavior) ? personaSettings?.appName ?? "" : "";
  const configuredMetrics = useMemo(() => resolvePersonaHeatMetrics(persona, personaSettings?.heatMetrics, personaBehavior), [persona, personaSettings?.heatMetrics, personaBehavior]);
  const scope = useMemo(
    () => personaBehavior === "mobile" ? scopeMobileMetrics(configuredMetrics, appName) : scopeDigitalMetrics(configuredMetrics, appName),
    [configuredMetrics, appName, personaBehavior]
  );
  const heatMetrics = scope.metrics;
  const dqlMetrics = useMemo(() => heatMetrics.filter((m) => m.type === "dql" || Boolean(m.dqlQuery?.trim())), [JSON.stringify(heatMetrics)]); // eslint-disable-line react-hooks/exhaustive-deps
  const customHeatQ = useMemo(
    () => (isTabLoaded && heatMetrics.length > 0)
      ? withSeed(buildCustomHeatQuery(heatMetrics, effectiveFrom, effectiveTo, effectiveInterval), refreshSeed)
      : withSeed(NOOP_QUERY, refreshSeed),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isTabLoaded, JSON.stringify(heatMetrics), persona, effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]
  );
  const customHeatR = useDql({ query: customHeatQ });
  // DQL heat metric slots — fixed hooks (React rules); noop when slot unused.
  // Must use useDql (not queryExecutionClient) — it runs in the platform context that
  // allows fetch user.events and other dataset reads the app OAuth token cannot access.
  const dql0Q = useMemo(() => isTabLoaded && dqlMetrics[0] ? withSeed(buildDqlHeatQuery(dqlMetrics[0], effectiveFrom, effectiveTo, effectiveInterval), refreshSeed) : withSeed(NOOP_QUERY, refreshSeed), [isTabLoaded, JSON.stringify(dqlMetrics[0]), effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dql1Q = useMemo(() => isTabLoaded && dqlMetrics[1] ? withSeed(buildDqlHeatQuery(dqlMetrics[1], effectiveFrom, effectiveTo, effectiveInterval), refreshSeed) : withSeed(NOOP_QUERY, refreshSeed), [isTabLoaded, JSON.stringify(dqlMetrics[1]), effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dql2Q = useMemo(() => isTabLoaded && dqlMetrics[2] ? withSeed(buildDqlHeatQuery(dqlMetrics[2], effectiveFrom, effectiveTo, effectiveInterval), refreshSeed) : withSeed(NOOP_QUERY, refreshSeed), [isTabLoaded, JSON.stringify(dqlMetrics[2]), effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dql3Q = useMemo(() => isTabLoaded && dqlMetrics[3] ? withSeed(buildDqlHeatQuery(dqlMetrics[3], effectiveFrom, effectiveTo, effectiveInterval), refreshSeed) : withSeed(NOOP_QUERY, refreshSeed), [isTabLoaded, JSON.stringify(dqlMetrics[3]), effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dql4Q = useMemo(() => isTabLoaded && dqlMetrics[4] ? withSeed(buildDqlHeatQuery(dqlMetrics[4], effectiveFrom, effectiveTo, effectiveInterval), refreshSeed) : withSeed(NOOP_QUERY, refreshSeed), [isTabLoaded, JSON.stringify(dqlMetrics[4]), effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dql5Q = useMemo(() => isTabLoaded && dqlMetrics[5] ? withSeed(buildDqlHeatQuery(dqlMetrics[5], effectiveFrom, effectiveTo, effectiveInterval), refreshSeed) : withSeed(NOOP_QUERY, refreshSeed), [isTabLoaded, JSON.stringify(dqlMetrics[5]), effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dql6Q = useMemo(() => isTabLoaded && dqlMetrics[6] ? withSeed(buildDqlHeatQuery(dqlMetrics[6], effectiveFrom, effectiveTo, effectiveInterval), refreshSeed) : withSeed(NOOP_QUERY, refreshSeed), [isTabLoaded, JSON.stringify(dqlMetrics[6]), effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dql7Q = useMemo(() => isTabLoaded && dqlMetrics[7] ? withSeed(buildDqlHeatQuery(dqlMetrics[7], effectiveFrom, effectiveTo, effectiveInterval), refreshSeed) : withSeed(NOOP_QUERY, refreshSeed), [isTabLoaded, JSON.stringify(dqlMetrics[7]), effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dql8Q = useMemo(() => isTabLoaded && dqlMetrics[8] ? withSeed(buildDqlHeatQuery(dqlMetrics[8], effectiveFrom, effectiveTo, effectiveInterval), refreshSeed) : withSeed(NOOP_QUERY, refreshSeed), [isTabLoaded, JSON.stringify(dqlMetrics[8]), effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dql9Q = useMemo(() => isTabLoaded && dqlMetrics[9] ? withSeed(buildDqlHeatQuery(dqlMetrics[9], effectiveFrom, effectiveTo, effectiveInterval), refreshSeed) : withSeed(NOOP_QUERY, refreshSeed), [isTabLoaded, JSON.stringify(dqlMetrics[9]), effectiveFrom, effectiveTo, effectiveInterval, refreshSeed]); // eslint-disable-line react-hooks/exhaustive-deps
  const dql0R = useDql({ query: dql0Q });
  const dql1R = useDql({ query: dql1Q });
  const dql2R = useDql({ query: dql2Q });
  const dql3R = useDql({ query: dql3Q });
  const dql4R = useDql({ query: dql4Q });
  const dql5R = useDql({ query: dql5Q });
  const dql6R = useDql({ query: dql6Q });
  const dql7R = useDql({ query: dql7Q });
  const dql8R = useDql({ query: dql8Q });
  const dql9R = useDql({ query: dql9Q });
  const dqlErrors = [dql0R, dql1R, dql2R, dql3R, dql4R, dql5R, dql6R, dql7R, dql8R, dql9R]
    .flatMap((result, i) => dqlMetrics[i] && result.isError
      ? [{ label: dqlMetrics[i].label, message: result.error.message }]
      : isTabLoaded && dqlMetrics[i] && result.isSuccess && isFrontendSessionErrorRateQuery(dqlMetrics[i].dqlQuery) && (recs(result)?.length === 0 || typeof recs(result)?.[0]?.iqError === "string")
        ? [{ label: dqlMetrics[i].label, message: String(recs(result)?.[0]?.iqError ?? "No error-rate metric data returned for this timeframe or selection. Check metric availability and filters.") }]
      : []);

  // ─── Query strings: only run real queries for visited tabs ──────────────
  const seed = refreshSeed;
  const svcQ     = isTabLoaded ? withSeed(serviceHealthQuery(effectiveFrom, effectiveTo, effectiveInterval), seed) : NOOP_QUERY;
  const svcPrevQ = isTabLoaded ? withSeed(serviceHealthQuery(tf.prevFrom, tf.prevTo, effectiveInterval), seed) : NOOP_QUERY;
  const logQ     = isTabLoaded ? withSeed(logErrorsQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const logPrevQ = isTabLoaded ? withSeed(logErrorsQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const hostQ    = isTabLoaded ? withSeed(hostHealthQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const hostPrevQ= isTabLoaded ? withSeed(hostHealthQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const k8sQ     = isTabLoaded ? withSeed(k8sQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const k8sPrevQ = isTabLoaded ? withSeed(k8sQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const secQ     = isTabLoaded ? withSeed(securityQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const secPrevQ = isTabLoaded ? withSeed(securityQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const atkQ     = isTabLoaded ? withSeed(attacksQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const atkPrevQ = isTabLoaded ? withSeed(attacksQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const dbQ      = isTabLoaded ? withSeed(databaseQuery(effectiveFrom, effectiveTo, effectiveInterval), seed) : NOOP_QUERY;
  const dbPrevQ  = isTabLoaded ? withSeed(databaseQuery(tf.prevFrom, tf.prevTo, effectiveInterval), seed) : NOOP_QUERY;
  const netErrQ  = isTabLoaded ? withSeed(networkErrorsQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const netErrPQ = isTabLoaded ? withSeed(networkErrorsQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const netConQ  = isTabLoaded ? withSeed(networkQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const netConPQ = isTabLoaded ? withSeed(networkQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const dxQ      = isTabLoaded ? withSeed(digitalExpQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const dxPrevQ  = isTabLoaded ? withSeed(digitalExpQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const synthQ   = isTabLoaded ? withSeed(syntheticQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const synthPQ  = isTabLoaded ? withSeed(syntheticQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const deplQ    = isTabLoaded ? withSeed(deploymentQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const deplPQ   = isTabLoaded ? withSeed(deploymentQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const wfQ      = isTabLoaded ? withSeed(workflowQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const wfPQ     = isTabLoaded ? withSeed(workflowQuery(tf.prevFrom, tf.prevTo), seed) : NOOP_QUERY;
  const dxTlQ    = isTabLoaded ? withSeed(digitalTimelapseQuery(effectiveFrom, effectiveTo, effectiveInterval), seed) : NOOP_QUERY;
  const dxTlPQ   = isTabLoaded ? withSeed(digitalTimelapseQuery(tf.prevFrom, tf.prevTo, effectiveInterval), seed) : NOOP_QUERY;
  const ptlQ     = isTabLoaded ? withSeed(platformTimelineQuery(effectiveFrom, effectiveTo, effectiveInterval), seed) : NOOP_QUERY;
  const ptlPQ    = isTabLoaded ? withSeed(platformTimelineQuery(tf.prevFrom, tf.prevTo, effectiveInterval), seed) : NOOP_QUERY;
  const secTlQ   = isTabLoaded ? withSeed(securityTimelapseQuery(effectiveFrom, effectiveTo, effectiveInterval), seed) : NOOP_QUERY;
  const deplTlQ  = isTabLoaded ? withSeed(deploymentTimelineQuery(effectiveFrom, effectiveTo, effectiveInterval), seed) : NOOP_QUERY;
  const davisQ   = isTabLoaded ? withSeed(davisProblemsQuery(effectiveFrom, effectiveTo), seed) : NOOP_QUERY;
  const davisTlQ = isTabLoaded ? withSeed(davisProblemsRawQuery(effectiveFrom, effectiveTo, effectiveInterval), seed) : NOOP_QUERY;

  // ─── DQL hooks (all at top level — no conditional hooks) ───────────────
  const svcR      = useDql({ query: svcQ });
  const svcPrevR  = useDql({ query: svcPrevQ });
  const logR      = useDql({ query: logQ });
  const logPrevR  = useDql({ query: logPrevQ });
  const hostR     = useDql({ query: hostQ });
  const hostPrevR = useDql({ query: hostPrevQ });
  const k8sR      = useDql({ query: k8sQ });
  const k8sPrevR  = useDql({ query: k8sPrevQ });
  const secR      = useDql({ query: secQ });
  const secPrevR  = useDql({ query: secPrevQ });
  const atkR      = useDql({ query: atkQ });
  const atkPrevR  = useDql({ query: atkPrevQ });
  const dbR       = useDql({ query: dbQ });
  const dbPrevR   = useDql({ query: dbPrevQ });
  const netErrR   = useDql({ query: netErrQ });
  const netErrPR  = useDql({ query: netErrPQ });
  const netConR   = useDql({ query: netConQ });
  const netConPR  = useDql({ query: netConPQ });
  const dxR       = useDql({ query: dxQ });
  const dxPrevR   = useDql({ query: dxPrevQ });
  const synthR    = useDql({ query: synthQ });
  const synthPR   = useDql({ query: synthPQ });
  const deplR     = useDql({ query: deplQ });
  const deplPR    = useDql({ query: deplPQ });
  const wfR       = useDql({ query: wfQ });
  const wfPR      = useDql({ query: wfPQ });
  const dxTlR     = useDql({ query: dxTlQ });
  const dxTlPR    = useDql({ query: dxTlPQ });
  const ptlR      = useDql({ query: ptlQ });
  const ptlPR     = useDql({ query: ptlPQ });
  const secTlR    = useDql({ query: secTlQ });
  const deplTlR   = useDql({ query: deplTlQ });
  const davisR    = useDql({ query: davisQ });
  const davisTlR  = useDql({ query: davisTlQ });

  // ─── Parse results ──────────────────────────────────────────────────────

  const curResults = useMemo(() => ({
    serviceHealth:    parseServiceHealth(recs(svcR)),
    logErrors:        parseLogErrors(recs(logR)),
    hostHealth:       parseHostHealth(recs(hostR)),
    k8s:              parseK8s(recs(k8sR)),
    security:         parseSecurity(recs(secR), recs(atkR)),
    database:         parseDatabase(recs(dbR)),
    network:          parseNetwork(recs(netErrR), recs(netConR)),
    digitalExp:       parseDigitalExp(recs(dxR), recs(synthR)),
    deployments:      parseDeployments(recs(deplR), recs(wfR)),
    digitalTimelapse: parseDigitalTimelapse(recs(dxTlR)),
    platformTimeline: parsePlatformTimeline(recs(ptlR)),
    securityTimelapse: parseSecurityTimelapse(recs(secTlR)),
  }), [svcR.data, logR.data, hostR.data, k8sR.data, secR.data, atkR.data, dbR.data, netErrR.data, netConR.data, dxR.data, synthR.data, deplR.data, wfR.data, dxTlR.data, ptlR.data, secTlR.data]);

  const prevResults = useMemo(() => ({
    serviceHealth:    parseServiceHealth(recs(svcPrevR)),
    logErrors:        parseLogErrors(recs(logPrevR)),
    hostHealth:       parseHostHealth(recs(hostPrevR)),
    k8s:              parseK8s(recs(k8sPrevR)),
    security:         parseSecurity(recs(secPrevR), recs(atkPrevR)),
    database:         parseDatabase(recs(dbPrevR)),
    network:          parseNetwork(recs(netErrPR), recs(netConPR)),
    digitalExp:       parseDigitalExp(recs(dxPrevR), recs(synthPR)),
    deployments:      parseDeployments(recs(deplPR), recs(wfPR)),
    digitalTimelapse: parseDigitalTimelapse(recs(dxTlPR)),
    platformTimeline: parsePlatformTimeline(recs(ptlPR)),
  }), [svcPrevR.data, logPrevR.data, hostPrevR.data, k8sPrevR.data, secPrevR.data, atkPrevR.data, dbPrevR.data, netErrPR.data, netConPR.data, dxPrevR.data, synthPR.data, deplPR.data, wfPR.data, dxTlPR.data, ptlPR.data]);

  // ─── Loading state ──────────────────────────────────────────────────────
  const deploymentBuckets = useMemo(() => parseDeploymentTimeline(recs(deplTlR)), [deplTlR.data]);
  const davisProblems: DavisProblemsResult | null = useMemo(() => parseDavisProblems(recs(davisR)), [davisR.data]);
  // Count of problems opened per bucket — aligned to the heat strip bars by makeTimeseries
  const davisProblemCounts: number[] | null = useMemo(() => parseDavisProblemsTimeseries(recs(davisTlR)), [davisTlR.data]);

  const isLoading = isTabLoaded && [svcR, logR, hostR, k8sR, secR, atkR, dbR, netErrR, netConR, dxR, synthR, deplR, wfR, dxTlR, ptlR, secTlR, deplTlR, davisR, davisTlR, customHeatR, dql0R, dql1R, dql2R, dql3R, dql4R, dql5R, dql6R, dql7R, dql8R, dql9R].some((r) => r.isLoading);

  // ─── Assessment ─────────────────────────────────────────────────────────
  const getThresholds = (personaId: string, behaviorId: string) => {
    return settings.personas[personaId]?.thresholds ?? settings.personas[behaviorId]?.thresholds ?? {};
  };

  const personaThresholds = getThresholds(persona, personaBehavior);
  const assessment = useMemo(
    () => {
      const standardMetrics: CustomHeatMetric[] = parseCustomHeat(recs(customHeatR), heatMetrics);
      const dqlResults = [
        dqlMetrics[0] ? parseDqlHeatResult(recs(dql0R), dqlMetrics[0]) : null,
        dqlMetrics[1] ? parseDqlHeatResult(recs(dql1R), dqlMetrics[1]) : null,
        dqlMetrics[2] ? parseDqlHeatResult(recs(dql2R), dqlMetrics[2]) : null,
        dqlMetrics[3] ? parseDqlHeatResult(recs(dql3R), dqlMetrics[3]) : null,
        dqlMetrics[4] ? parseDqlHeatResult(recs(dql4R), dqlMetrics[4]) : null,
        dqlMetrics[5] ? parseDqlHeatResult(recs(dql5R), dqlMetrics[5]) : null,
        dqlMetrics[6] ? parseDqlHeatResult(recs(dql6R), dqlMetrics[6]) : null,
        dqlMetrics[7] ? parseDqlHeatResult(recs(dql7R), dqlMetrics[7]) : null,
        dqlMetrics[8] ? parseDqlHeatResult(recs(dql8R), dqlMetrics[8]) : null,
        dqlMetrics[9] ? parseDqlHeatResult(recs(dql9R), dqlMetrics[9]) : null,
      ].filter(Boolean) as CustomHeatMetric[];
      const customMetrics = [...standardMetrics, ...dqlResults];
      return computeAssessment(appName ? EMPTY_RESULTS : curResults, appName ? EMPTY_RESULTS : prevResults, personaBehavior, personaThresholds ?? {}, tf, customMetrics.length > 0 ? customMetrics : undefined, heatMetrics, settings.global?.healthScoreThresholds);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [curResults, prevResults, personaBehavior, personaThresholds, tf, customHeatR.data, dql0R.data, dql1R.data, dql2R.data, dql3R.data, dql4R.data, dql5R.data, dql6R.data, dql7R.data, dql8R.data, dql9R.data, dqlMetrics, heatMetrics, settings.global?.healthScoreThresholds, appName]
  );
  const isDeveloperPartial = personaBehavior === "developer" && isLoading && assessment.dataAvailable && assessment.heatScores.length > 1;

  // ─── Sparkline enrichment — attach per-metric timeline to each item ────
  const assessmentWithSparklines = useMemo(() => {
    const sparklineFor = (item: AssessmentItem): number[] => {
      if (appName) return assessment.bucketDetails.flatMap(bucket => {
        const value = bucket.metrics.find(metric => metric.label === item.metricLabel)?.value;
        return value === undefined ? [] : [value];
      });
      const t = item.title.toLowerCase();
      if (t.includes("response") || t.includes("latency")) return curResults.serviceHealth?.rtTimeline ?? [];
      if (t.includes("cpu")) return curResults.hostHealth?.cpuTimeline ?? [];
      if (t.includes("lcp") || t.includes("experience")) return curResults.digitalTimelapse?.lcpTimeline ?? curResults.digitalExp?.lcpTimeline ?? [];
      if (t.includes("database") || t.includes("query")) return curResults.database?.rtTimeline ?? [];
      if (t.includes("log")) return curResults.logErrors?.logTimeline ?? [];
      if (t.includes("error")) return curResults.serviceHealth?.errorTimeline?.length ? curResults.serviceHealth.errorTimeline : curResults.digitalTimelapse?.errorRateTimeline ?? [];
      if (t.includes("duration")) return curResults.digitalTimelapse?.durationTimeline ?? [];
      if (t.includes("ttfb")) return curResults.digitalTimelapse?.ttfbTimeline ?? [];
      if (t.includes("attack") || t.includes("security")) return curResults.securityTimelapse?.attackTimeline ?? [];
      return [];
    };
    const enrich = (items: import("../types").AssessmentItem[]) =>
      items.map((item) => {
        const sl = sparklineFor(item);
        return sl.length >= 2 ? { ...item, sparkline: sl } : item;
      });
    return { ...assessment, redItems: enrich(assessment.redItems), yellowItems: enrich(assessment.yellowItems), greenItems: enrich(assessment.greenItems) };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assessment, curResults, appName]);

  // ─── Health score history ───────────────────────────────────────────────
  const healthHistory: HealthHistory = useMemo(() => {
    try { return JSON.parse(healthHistoryState.data?.value as string ?? "{}"); } catch { return {}; }
  }, [healthHistoryState.data?.value]); // eslint-disable-line react-hooks/exhaustive-deps

  const healthHistoryKey = appName ? JSON.stringify([persona, appName]) : persona;
  const personaHealthReadings: HealthReading[] = useMemo(
    () => segments.length ? [] : (healthHistory[healthHistoryKey] ?? []).slice(-14),
    [healthHistory, healthHistoryKey, segments]
  );

  useEffect(() => {
    if (segments.length || !assessment.dataAvailable || isDeveloperPartial) return;
    const now = Date.now();
    const prev = healthHistory[healthHistoryKey] ?? [];
    // Only record once per 15 min to avoid spam on auto-refresh
    if (prev.length > 0 && now - prev[prev.length - 1].ts < 15 * 60 * 1000) return;
    const next: HealthHistory = { ...healthHistory, [healthHistoryKey]: [...prev, { score: assessment.healthScore, ts: now }].slice(-14) };
    saveHealthRaw({ key: HEALTH_HISTORY_KEY, body: { value: JSON.stringify(next) } });
  }, [assessment.dataAvailable, assessment.healthScore, healthHistoryKey, isDeveloperPartial]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Forecast helpers ───────────────────────────────────────────────────
  const [forecastSparkline, setForecastSparkline] = useState<number[]>([]);
  const [forecastLabel, setForecastLabel] = useState("");
  const [forecastColor, setForecastColor] = useState("#4589FF");
  const [forecastFromMs, setForecastFromMs] = useState(0);
  const [forecastToMs, setForecastToMs] = useState(0);
  // tracks which data source / field to use when requerying forecast over a longer range
  const [forecastRequeryType, setForecastRequeryType] = useState<
    "svcRt" | "svcErr" | "cpu" | "lcp" | "db" | "log" | "dxErr" | "dxDur" | "dxTtfb" | "dxFcp"
  >("svcRt");
  const [forecastMetric, setForecastMetric] = useState<(typeof heatMetrics)[number] | null>(null);

  const handleUpdateThreshold = useCallback((label: string, warn: number | undefined, crit: number | undefined) => {
    const updated = configuredMetrics.map((m) =>
      m.label === label ? { ...m, warningThreshold: warn, criticalThreshold: crit } : m
    );
    const nextSettings: SavedSettings = {
      ...settings,
      personas: {
        ...settings.personas,
        [persona]: {
          ...(settings.personas[persona] ?? { appLinks: [], thresholds: {} }),
          heatMetrics: updated,
        },
      },
    };
    void handleSaveSettings(nextSettings).catch((error: unknown) => setSettingsSaveError(`Could not save threshold: ${error instanceof Error ? error.message : String(error)}`));
  }, [configuredMetrics, settings, persona, handleSaveSettings]);

  const handleForecast = useCallback((item: AssessmentItem) => {
    if (appName) {
      const metric = heatMetrics.find(value => value.label === item.metricLabel);
      if (!metric) return;
      const timeline = assessment.bucketDetails.flatMap(bucket => {
        const value = bucket.metrics.find(entry => entry.label === metric.label)?.value;
        return value === undefined ? [] : [value];
      });
      setForecastMetric(metric);
      setForecastSparkline(timeline);
      setForecastLabel(`${metric.label} — ${appName}`);
      setForecastColor(({ red: "#EF4444", yellow: "#F59E0B", green: "#10B981" })[item.severity]);
      const endMs = Date.parse(effectiveTo.slice(1, -1));
      setForecastToMs(endMs);
      setForecastFromMs(endMs - timeline.length * intervalMilliseconds(effectiveInterval));
      setForecastItem(item);
      return;
    }
    setForecastMetric(null);
    const t = item.title.toLowerCase();
    type RequeryType = "svcRt" | "svcErr" | "cpu" | "lcp" | "db" | "log" | "dxErr" | "dxDur" | "dxTtfb" | "dxFcp";
    let requeryType: RequeryType = "svcRt";
    const sparkline = (() => {
      if (t.includes("response") || t.includes("latency")) { requeryType = "svcRt"; return curResults.serviceHealth?.rtTimeline ?? []; }
      if (t.includes("cpu")) { requeryType = "cpu"; return curResults.hostHealth?.cpuTimeline ?? []; }
      if (t.includes("lcp") || t.includes("experience")) { requeryType = "lcp"; return curResults.digitalTimelapse?.lcpTimeline ?? curResults.digitalExp?.lcpTimeline ?? []; }
      if (t.includes("database") || t.includes("query")) { requeryType = "db"; return curResults.database?.rtTimeline ?? []; }
      if (t.includes("log")) { requeryType = "log"; return curResults.logErrors?.logTimeline ?? []; }
      if (t.includes("error")) {
        const svcTl = curResults.serviceHealth?.errorTimeline;
        if (svcTl?.length) { requeryType = "svcErr"; return svcTl; }
        requeryType = "dxErr"; return curResults.digitalTimelapse?.errorRateTimeline ?? [];
      }
      if (t.includes("duration")) { requeryType = "dxDur"; return curResults.digitalTimelapse?.durationTimeline ?? []; }
      if (t.includes("ttfb")) { requeryType = "dxTtfb"; return curResults.digitalTimelapse?.ttfbTimeline ?? []; }
      if (t.includes("fcp")) { requeryType = "dxFcp"; return curResults.digitalTimelapse?.lcpTimeline ?? []; }
      return [];
    })();
    const colors = { red: "#EF4444", yellow: "#F59E0B", green: "#10B981" };
    setForecastSparkline(sparkline);
    setForecastLabel(item.title);
    setForecastColor(colors[item.severity]);
    setForecastToMs(Date.parse(effectiveTo.slice(1, -1)));
    setForecastFromMs(Date.parse(effectiveFrom.slice(1, -1)));
    setForecastItem(item);
    setForecastRequeryType(requeryType);
  }, [curResults, appName, heatMetrics, assessment.bucketDetails, effectiveInterval, effectiveFrom, effectiveTo]);

  const handleForecastRequery = useCallback(async (analyzeDays: number, datapointMinutes: number): Promise<number[]> => {
    if (forecastMetric) {
      const bucketMs = datapointMinutes * 60000;
      const endMs = Math.floor(Date.now() / bucketMs) * bucketMs;
      const startMs = endMs - analyzeDays * 86400000;
      const result = await fetchDeepDiveSeriesRange([forecastMetric], undefined, startMs, endMs, bucketMs, false, 1400, undefined, false, executeDetail);
      if (result.errors.length) throw new Error(result.errors.join("; "));
      const values = result.series[0]?.values;
      if (!values || values.some(value => value === null)) throw new Error("Complete application-scoped metric history is unavailable.");
      return parseMetricTimeline(values.filter((value): value is number => value !== null), forecastMetric.displayUnit);
    }
    const from = `now()-${analyzeDays}d`;
    const to = "now()";
    const isDx = forecastRequeryType.startsWith("dx");
    const q = forecastRequeryType === "log" ? logErrorsQuery(from, to)
      : forecastRequeryType === "cpu" ? hostHealthQuery(from, to)
      : forecastRequeryType === "db" ? databaseQuery(from, to)
      : isDx ? digitalTimelapseQuery(from, to)
      : serviceHealthQuery(from, to);
    try {
      const res = await queryExecutionClient.queryExecute({ body: { query: q, requestTimeoutMilliseconds: 60000, ...(segments.length ? { filterSegments: segments } : {}) } });
      const records = (res.result as any)?.records ?? [];
      if (forecastRequeryType === "log") return parseLogErrors(records)?.logTimeline ?? [];
      if (isDx) {
        const parsed = parseDigitalTimelapse(records);
        if (!parsed) return forecastSparkline;
        if (forecastRequeryType === "dxErr") return parsed.errorRateTimeline;
        if (forecastRequeryType === "dxDur") return parsed.durationTimeline;
        if (forecastRequeryType === "dxTtfb") return parsed.ttfbTimeline;
        return parsed.lcpTimeline;
      }
      const parsed = parseServiceHealth(records);
      if (forecastRequeryType === "svcErr") return parsed?.errorTimeline ?? [];
      return parsed?.rtTimeline ?? [];
    } catch (error) {
      if (segments.length) throw error;
      return forecastSparkline;
    }
  }, [forecastRequeryType, forecastSparkline, forecastMetric, segments, executeDetail]);

  // ─── Hotness historical query (for Heatmap / Forecast panel "Analyze" slider) ────
  // Always uses absolute timestamps so the result is independent of the app's selected timeframe.
  // fetchDeepDiveSeriesRange handles all metric types (standard timeseries + custom dqlQuery).
  const getHotnessHistory = useCallback(async (days: number): Promise<number[]> => {
    if (heatMetrics.length === 0) return assessment.heatScores;
    const bucketMs = 3600000;
    const endMs = Math.floor(Date.now() / bucketMs) * bucketMs;
    const result = await fetchDeepDiveSeriesRange(heatMetrics, undefined, endMs - days * 86400000, endMs, bucketMs, false, 1400, undefined, false, executeDetail);
    if (result.errors.length) throw new Error(result.errors.join("; "));
    if (result.series.length === 0) throw new Error("No history data returned for the selected window.");
    // Replace nulls with 0 so sparse hours don't block the heatmap from rendering.
    const timelines = result.series.map((series, index) =>
      parseMetricTimeline(series.values.map(v => v ?? 0), heatMetrics[index].displayUnit)
    );
    const inverted = heatMetrics.map(metric =>
      metric.warningThreshold !== undefined && metric.criticalThreshold !== undefined && metric.warningThreshold > metric.criticalThreshold
    );
    return computeHeat(
      timelines.map((timeline, index) => inverted[index] ? timeline.map(value => -value) : timeline),
      (index, bucketIndex) => !inverted[index] || heatMetrics[index].warningThreshold === undefined || timelines[index][bucketIndex] <= heatMetrics[index].warningThreshold!
    );
  }, [heatMetrics, assessment.heatScores, segments, executeDetail]); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Persona picker ─────────────────────────────────────────────────────
  const handlePersonaApply = useCallback((p: PersonaId) => {
    setPersona(p);
    dismissPicker();
  }, [setPersona, dismissPicker]);

  // ─── Render ─────────────────────────────────────────────────────────────
  const activePersonaDef = allPersonas.find((p) => p.id === persona) ?? allPersonas[0];
  const probeGeneration = JSON.stringify([persona, effectiveFrom, effectiveTo, effectiveInterval, refreshSeed, settings.personas, settings.customPersonas, settings.global?.healthScoreThresholds]);
  const [probeResults, setProbeResults] = useState<Record<string, { generation: string; status: PersonaHealthStatus }>>({});
  const reportProbe = useCallback((id: PersonaId, generation: string, status: PersonaHealthStatus) => {
    setProbeResults((prev) => {
      const old = prev[id];
      if (old?.generation === generation && old.status.state === status.state
        && (status.state !== "ready" || (old.status.state === "ready" && old.status.health === status.health))
        && (status.state !== "error" || (old.status.state === "error" && old.status.message === status.message))) return prev;
      return { ...prev, [id]: { generation, status } };
    });
  }, []);
  const probePersonas = useMemo(() => allPersonas.map((p) => {
    const behavior = p.basePersonaId ?? p.id;
    const ownApp = ["digital", "mobile"].includes(behavior) ? settings.personas[p.id]?.appName ?? "" : "";
    const metrics = resolvePersonaHeatMetrics(p.id, settings.personas[p.id]?.heatMetrics, behavior);
    const ownScope = behavior === "mobile" ? scopeMobileMetrics(metrics, ownApp) : scopeDigitalMetrics(metrics, ownApp);
    return {
      id: p.id,
      behavior,
      metrics: ownScope.metrics,
      unavailable: ownScope.unavailable,
      fallbackAvailable: behavior === "digital" ? !ownApp : behavior !== "mobile",
      thresholds: settings.personas[p.id]?.thresholds ?? settings.personas[behavior]?.thresholds ?? {},
    };
  }), [allPersonas, settings.personas, appName]);
  const activeMetricError = customHeatR.isError || dqlErrors.length > 0 || scope.unavailable.length > 0;
  const activeStatus: PersonaHealthStatus = isLoading
    ? { state: "loading" }
    : activeMetricError
      ? { state: "error", message: "A configured metric query failed." }
      : { state: "ready", health: assessment.overallHealth };
  const personaHealthMap: Record<string, PersonaHealthStatus> = {};
  for (const p of allPersonas) {
    const result = probeResults[p.id];
    personaHealthMap[p.id] = p.id === persona ? activeStatus
      : !isLoading && result?.generation === probeGeneration ? result.status : { state: "loading" };
  }

  const handleGlobalHotspot = useCallback(() => {
    // Find worst ready persona by health: red > yellow > green
    const rank = (s: PersonaHealthStatus) => s.state === "ready" ? (s.health === "red" ? 3 : s.health === "yellow" ? 2 : 1) : 0;
    let bestId = persona as string;
    let bestRank = rank(personaHealthMap[persona] ?? { state: "loading" });
    for (const [id, status] of Object.entries(personaHealthMap)) {
      if (rank(status) > bestRank) { bestRank = rank(status); bestId = id; }
    }
    setGhsOriginalPersona(persona);
    if (bestId !== persona) setPersona(bestId as typeof persona);
    setGlobalHotspotPending(true);
  }, [persona, personaHealthMap, setPersona]);

  const dtIntelligenceEnabled = settings.global?.dtIntelligenceEnabled ?? false;
  const buildDTPrompt = useCallback(() => buildDTPromptNavigatorIQ({
    assessment: assessmentWithSparklines,
    curResults: appName ? EMPTY_RESULTS : curResults,
    persona: `${activePersonaDef.label}${appName ? ` — ${appName}` : ""}`,
    tabLabel: tf.label,
  }), [assessmentWithSparklines, curResults, activePersonaDef, tf.label, appName]);

  const headerStyle: React.CSSProperties = {
    background: "linear-gradient(135deg,rgba(9,12,22,0.98) 0%,rgba(12,16,28,0.98) 100%)",
    borderBottom: "1px solid rgba(69,137,255,0.2)",
    padding: "0 16px",
    display: "flex",
    alignItems: "center",
    gap: 10,
    height: 56,
    flexShrink: 0,
    backdropFilter: "blur(8px)",
    zIndex: 200,
  };

  return (
    <DTIntelligenceContext.Provider value={{ open: dtOpen, close: () => setDtOpen(false), activeTab: 0, enabled: dtIntelligenceEnabled }}>
    <WatchpointProvider persona={persona} refreshSeed={refreshSeed}>
    <EasterEgg />
    <div className="iq-page">
      {pendingRange && (
        <div style={{ position: "fixed", inset: 0, zIndex: 110000, background: "rgba(0,0,0,0.75)", display: "flex", alignItems: "center", justifyContent: "center", padding: 18 }}
          onKeyDown={event => { if (event.key === "Escape") setPendingRange(null); }}>
          <div role="dialog" aria-modal="true" aria-labelledby="timeframe-warning-title" style={{ background: "#111827", border: "1px solid rgba(69,137,255,0.5)", borderRadius: 12, padding: 24, maxWidth: 450, color: "#fff", boxShadow: "0 16px 64px rgba(0,0,0,0.7)" }}>
            <h2 id="timeframe-warning-title" style={{ margin: "0 0 12px", fontSize: 18 }}>Confirm longer timeframe</h2>
            <p style={{ color: "rgba(255,255,255,0.8)", lineHeight: 1.5 }}>Timeframes longer than 7 days can increase data consumption and costs. Run queries for this timeframe?</p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
              <button autoFocus onClick={() => setPendingRange(null)}>Cancel</button>
              <button onClick={() => {
                if (pendingRange.kind === "selection") {
                  setTimeframeError("");
                  setTimeframe(pendingRange.value);
                  setZoom(null);
                } else {
                  applyZoomRange(pendingRange.from, pendingRange.to);
                }
                setPendingRange(null);
              }}>Run queries</button>
            </div>
          </div>
        </div>
      )}
      {!isLoading && probePersonas.filter((p) => p.id !== persona).map((p) => (
        <PersonaHealthProbe key={`${p.id}:${probeGeneration}`} {...p} generation={probeGeneration} current={curResults} previous={prevResults} timeframe={tf} from={effectiveFrom} to={effectiveTo} interval={effectiveInterval} seed={refreshSeed} healthScoreThresholds={settings.global?.healthScoreThresholds} report={reportProbe} />
      ))}
      <PersonaPickerModal
        appVersion={APP_VERSION}
        whatsNew={IQ_WHATS_NEW}
        personas={allPersonas}
        settingsReady={!sharedState.isLoading && !userState.isLoading}
        defaultPersonaId={allPersonas.some(p => p.id === settings.global?.defaultPersona) ? settings.global?.defaultPersona : allPersonas[0].id}
        onApply={handlePersonaApply}
        personaHealth={personaHealthMap}
        skipInitialWelcome={pickerDismissed}
      />

      {/* ── Header ── */}
      <div style={headerStyle}>
        {/* Branding */}
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          <span style={{ fontSize: 20 }}>🧭</span>
          <span style={{ fontSize: 14, fontWeight: 800, color: "#fff", letterSpacing: "0.01em", whiteSpace: "nowrap" }}>NavigatorIQ Launcher</span>
        </div>

        {/* Persona chip */}
        <PersonaChip persona={activePersonaDef} personas={allPersonas} onSelect={setPersona} personaHealth={personaHealthMap} />

        {/* Global HotSpot */}
        <button onClick={handleGlobalHotspot} title="Scan all personas and open FTR for the hottest metric" style={{ background: "rgba(239,68,68,0.15)", border: "1px solid rgba(239,68,68,0.45)", borderRadius: 7, color: "#f87171", fontSize: 12, fontWeight: 700, padding: "5px 10px", cursor: "pointer", flexShrink: 0, whiteSpace: "nowrap" }}>🌐 HotSpot</button>

        {/* Divider */}
        <div style={{ width: 1, height: 24, background: "rgba(255,255,255,0.12)", flexShrink: 0 }} />

        {/* Timeframe selector */}
        <div style={{ flexShrink: 0 }}>
          <TimeframeSelector value={selectorValue} onChange={handleTimeframeChange} />
        </div>
        <div style={{ flex: "1 1 120px", minWidth: 0 }}>
          <SegmentSelector variant="compact" />
        </div>

        {/* Right controls */}
        <div style={{ display: "flex", gap: 6, flexShrink: 0, alignItems: "center", marginLeft: "auto" }}>
          {dtIntelligenceEnabled && (
            <DTIntelligenceButton open={dtOpen} onToggle={() => setDtOpen((v) => !v)} />
          )}
          <button
            onClick={() => setRefreshSeed((s) => s + 1)}
            title="Refresh queries"
            style={{ background: "rgba(255,255,255,0.06)", border: "1px solid rgba(255,255,255,0.12)", borderRadius: 6, color: "rgba(255,255,255,0.7)", fontSize: 14, padding: "4px 8px", cursor: "pointer" }}
          >
            ⟳
          </button>
          <button
            onClick={() => setAutomateOpen(true)}
            disabled={segments.length > 0}
            title={segments.length ? "Automated workflows do not support the selected segment. Clear it to create a workflow." : "Create an automated weekly report workflow for this persona"}
            style={{ background: "#4589FF", border: "1px solid rgba(69,137,255,0.8)", borderRadius: 6, color: "#fff", fontSize: 12, fontWeight: 700, padding: "5px 10px", cursor: "pointer", display: "flex", alignItems: "center", gap: 5, lineHeight: 1 }}
          >
            <AutomateIcon />
            Automate
          </button>
          <button
            onClick={() => setHelpOpen(true)}
            title="Help"
            style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.15)", borderRadius: 6, color: "rgba(255,255,255,0.6)", fontSize: 13, fontWeight: 700, padding: "5px 8px", cursor: "pointer", lineHeight: 1 }}
          >
            ?
          </button>
          <button
            onClick={() => setSettingsOpen(true)}
            title="Settings"
            style={{ background: "rgba(69,137,255,0.1)", border: "1px solid rgba(69,137,255,0.25)", borderRadius: 6, color: "#7ab4ff", fontSize: 14, fontWeight: 600, padding: "5px 9px", cursor: "pointer", lineHeight: 1 }}
          >
            ⚙
          </button>
          <span style={{ fontSize: 11, opacity: 0.4, fontFamily: "monospace" }}>v{APP_VERSION}</span>
        </div>
      </div>

      {segments.length > 0 && <div role="status" style={{ padding: "5px 16px", color: "#b9d1ff", background: "rgba(69,137,255,0.12)", fontSize: 11 }}>
        Segment filters apply to queries. Data types not included in a segment may return no results. Saved health history and automated workflows are unavailable while segments are selected. Watchpoint rules use the current selection.
      </div>}

      {/* ── Zoom banner ── */}
      {zoom && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 16px", background: "rgba(69,137,255,0.1)", borderBottom: "1px solid rgba(69,137,255,0.3)" }}>
          <span style={{ fontSize: 11, color: "#7ab4ff", fontWeight: 700 }}>🔍 Zoomed:</span>
          <span style={{ fontSize: 11, color: "rgba(255,255,255,0.7)", fontFamily: "monospace" }}>{zoom.label}</span>
          <span style={{ fontSize: 11, color: "rgba(255,255,255,0.35)" }}>({effectiveInterval} buckets)</span>
          <button
            onClick={() => setZoom(null)}
            style={{ marginLeft: "auto", fontSize: 11, fontWeight: 700, padding: "2px 10px", borderRadius: 5, cursor: "pointer", background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.4)", color: "#7ab4ff" }}
          >
            ✕ Exit zoom
          </button>
        </div>
      )}

      {/* ── Content ── */}
      <div className="iq-content">
        <div className="iq-main">
          {dtIntelligenceEnabled && <DTIWrapper buildPrompt={buildDTPrompt} />}
          {settingsSaveError && <div role="alert" style={{ color: "#F87171", marginBottom: 12, fontSize: 12 }}>{settingsSaveError}</div>}
          {timeframeError && <div role="alert" style={{ color: "#F87171", marginBottom: 12, fontSize: 12 }}>{timeframeError}</div>}
          {appName && <div style={{ color: "rgba(255,255,255,0.6)", fontSize: 12, marginBottom: 10 }}>Application: {appName}. Problem and deployment overlays are environment-wide; saved watchpoints show their own application filters.</div>}
          {scope.unavailable.length > 0 && <div role="alert" style={{ color: "#FBBF24", marginBottom: 12, fontSize: 12 }}>Unavailable for this application: {scope.unavailable.join(", ")}. Configure an application filter for each custom metric in Settings.</div>}
          {personaBehavior === "digital" && hasLegacyDigitalErrorRateThresholds(personaSettings?.heatMetrics) && <div role="alert" style={{ color: "#FBBF24", marginBottom: 12, fontSize: 12 }}>Previous Digital Error Rate percentage thresholds are disabled because the metric now uses errors per active session-minute. Set new thresholds in Settings.</div>}
          {appName && customHeatR.isError && <div role="alert" style={{ color: "#F87171", marginBottom: 12, fontSize: 12 }}>Application-scoped metric query failed: {customHeatR.error.message}</div>}
          {dqlErrors.length > 0 && (
            <div role="alert" style={{ padding: "12px 14px", marginBottom: 16, background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.35)", borderRadius: 8, color: "#F87171", fontSize: 12 }}>
              <strong>Metric query failed. The assessment may be incomplete.</strong>
              {dqlErrors.map((error, i) => <div key={i} style={{ marginTop: 4 }}>{error.label}: {error.message}</div>)}
            </div>
          )}
          {(isLoading || dqlErrors.length === 0 || assessment.heatScores.length > 0) && (
            <AssessmentPanel key={persona} assessment={assessmentWithSparklines} isLoading={isLoading && !isDeveloperPartial} isPartial={isDeveloperPartial} onForecast={handleForecast} persona={personaBehavior} personaLabel={activePersonaDef.label} heatMetrics={heatMetrics} deploymentBuckets={deploymentBuckets} davisProblemCounts={davisProblemCounts} davisProblems={davisProblems} onUpdateThreshold={handleUpdateThreshold} healthReadings={personaHealthReadings} getHotnessHistory={getHotnessHistory} bucketMs={intervalMilliseconds(effectiveInterval)} from={effectiveFrom} to={effectiveTo} onZoomRange={handleZoomRange} deepDiveRiskZ={settings.global?.deepDiveRiskZ} deepDiveLookback={settings.global?.deepDiveLookbackBuckets} ftrPills={settings.global?.ftrPills} stripPills={settings.global?.stripPills} globalHotspotPending={globalHotspotPending} onGlobalHotspotHandled={() => setGlobalHotspotPending(false)} onGhsClose={ghsOriginalPersona !== null ? () => { if (ghsOriginalPersona !== null) { setPersona(ghsOriginalPersona); setGhsOriginalPersona(null); } setGlobalHotspotPending(false); } : undefined} appName={appName} />
          )}
        </div>
      </div>

      {/* ── Modals ── */}
      {automateOpen && (
        <AutomateModal
          persona={appName ? { ...activePersonaDef, label: `${activePersonaDef.label} — ${appName}` } : activePersonaDef}
          heatMetrics={heatMetrics}
          onClose={() => setAutomateOpen(false)}
        />
      )}
      {helpOpen && <HelpModal onClose={() => setHelpOpen(false)} />}

      {settingsOpen && (
        <SettingsPanel
          settings={settings}
          onSave={handleSaveSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {forecastItem && forecastSparkline.length > 0 && (
        <ForecastModal
          label={forecastLabel}
          sparkline={forecastSparkline}
          color={forecastColor}
          fromMs={forecastFromMs}
          toMs={forecastToMs}
          onClose={() => setForecastItem(null)}
          getRequeryData={handleForecastRequery}
        />
      )}
    </div>
    </WatchpointProvider>
    </DTIntelligenceContext.Provider>
  );
}

// ── DTIWrapper: child of DTIntelligenceContext.Provider so the hook can read context ──
function DTIWrapper({ buildPrompt }: { buildPrompt: () => { text: string; contextData: string } }) {
  const { panel } = useDTIntelligence(0, buildPrompt);
  return <>{panel}</>;
}

// ─── Automate button icon (3×3 grid of dots) ─────────────────────────────────

function AutomateIcon() {
  return (
    <span style={{ display: "inline-grid", gridTemplateColumns: "repeat(3, 3px)", gap: "1.5px", verticalAlign: "middle", lineHeight: 0 }}>
      {Array(9).fill(null).map((_, i) => (
        <span key={i} style={{ width: 3, height: 3, background: "rgba(255,255,255,0.9)", borderRadius: 0.5, display: "block" }} />
      ))}
    </span>
  );
}

// ─── Copy Report button ──────────────────────────────────────────────────────

function CopyReportButton({ assessment, persona, tabLabel }: { assessment: import("../types").Assessment; persona: string; tabLabel: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    const ts = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const statusEmoji = assessment.overallHealth === "red" ? "🔴" : assessment.overallHealth === "yellow" ? "🟡" : "🟢";
    const statusLabel = assessment.overallHealth === "red" ? "Critical" : assessment.overallHealth === "yellow" ? "Warning" : "Healthy";

    const lines: string[] = [
      `*NavigatorIQ — ${persona} — ${tabLabel}*`,
      `${statusEmoji} *${statusLabel}* · ${assessment.redItems.length} Critical · ${assessment.yellowItems.length} Warning · ${assessment.greenItems.length} Healthy`,
      "",
    ];

    if (assessment.narrative) {
      lines.push(`_${assessment.narrative}_`, "");
    }

    if (assessment.redItems.length > 0) {
      lines.push(`*🔴 Needs Immediate Attention (${assessment.redItems.length})*`);
      for (const item of assessment.redItems) {
        const val = item.metricValue !== undefined ? ` — ${item.metricValue.toFixed(1)}${item.metricUnit ?? ""}` : "";
        lines.push(`• ${item.title}${val}`);
      }
      lines.push("");
    }

    if (assessment.yellowItems.length > 0) {
      lines.push(`*🟡 Potential Issues (${assessment.yellowItems.length})*`);
      for (const item of assessment.yellowItems) {
        const val = item.metricValue !== undefined ? ` — ${item.metricValue.toFixed(1)}${item.metricUnit ?? ""}` : "";
        lines.push(`• ${item.title}${val}`);
      }
      lines.push("");
    }

    lines.push(`_Generated ${ts} via NavigatorIQ_`);

    navigator.clipboard.writeText(lines.join("\n")).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <button
      onClick={handleCopy}
      title="Copy assessment report to clipboard (Slack-ready)"
      style={{
        background: copied ? "rgba(16,185,129,0.15)" : "rgba(255,255,255,0.05)",
        border: `1px solid ${copied ? "rgba(16,185,129,0.4)" : "rgba(255,255,255,0.15)"}`,
        borderRadius: 6,
        color: copied ? "#34D399" : "rgba(255,255,255,0.6)",
        fontSize: 12, fontWeight: 600, padding: "5px 10px", cursor: "pointer",
        transition: "all 0.2s", whiteSpace: "nowrap" as const,
      }}
    >
      {copied ? "✓ Copied!" : "📋 Share"}
    </button>
  );
}

// ─── Persona chip with inline dropdown ──────────────────────────────────────

interface PersonaChipProps {
  persona: { id: PersonaId; icon: string; label: string };
  personas: { id: PersonaId; icon: string; label: string; description: string }[];
  onSelect: (id: PersonaId) => void;
  personaHealth?: Record<string, PersonaHealthStatus>;
}

function PersonaChip({ persona, personas, onSelect, personaHealth }: PersonaChipProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const currentStatus = personaHealth?.[persona.id];
  return (
    <div ref={ref} style={{ position: "relative", flexShrink: 0 }}>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{ display: "flex", alignItems: "center", gap: 6, background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 20, padding: "4px 12px", color: "#7ab4ff", fontSize: 12, fontWeight: 700, cursor: "pointer" }}
      >
        <span>{persona.icon}</span>
        <span>{persona.label}</span>
        <PersonaHealthIndicator status={currentStatus} />
        <span style={{ fontSize: 10, opacity: 0.7 }}>{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div style={{ position: "absolute", top: "calc(100% + 8px)", left: 0, background: "#0f1422", border: "1px solid rgba(69,137,255,0.25)", borderRadius: 10, padding: 8, zIndex: 1000, minWidth: 220, boxShadow: "0 8px 32px rgba(0,0,0,0.6)" }}>
          {personas.map((p) => {
            const status = personaHealth?.[p.id];
            return (
              <button
                key={p.id}
                onClick={() => { onSelect(p.id); setOpen(false); }}
                style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "7px 10px", border: "none", borderRadius: 6, background: p.id === persona.id ? "rgba(69,137,255,0.15)" : "transparent", color: p.id === persona.id ? "#7ab4ff" : "rgba(255,255,255,0.8)", fontSize: 12, fontWeight: p.id === persona.id ? 700 : 400, cursor: "pointer", textAlign: "left" as const }}
              >
                <span style={{ fontSize: 16 }}>{p.icon}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: p.id === persona.id ? 700 : 600 }}>{p.label}</div>
                  <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)" }}>{p.description}</div>
                </div>
                <PersonaHealthIndicator status={status} />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
