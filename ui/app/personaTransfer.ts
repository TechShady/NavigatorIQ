import type { AppLink, HeatMetricConfig, PersonaDef, PersonaSettings } from "./types";

export interface PersonaExport {
  format: "navigatoriq-persona";
  version: 1;
  persona: PersonaDef;
  settings: PersonaSettings;
}

export function clonePersonaSettings(settings: PersonaSettings): PersonaSettings {
  return {
    ...settings,
    appLinks: settings.appLinks.map((link) => ({ ...link })),
    thresholds: { ...settings.thresholds },
    heatMetrics: settings.heatMetrics?.map((metric) => ({
      ...metric,
      dimensionConfig: metric.dimensionConfig ? { ...metric.dimensionConfig } : undefined,
    })),
  };
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function optional(value: unknown, type: "string" | "number" | "boolean"): boolean {
  return value === undefined || (typeof value === type && (type !== "number" || Number.isFinite(value)));
}

function validMetric(value: unknown): value is HeatMetricConfig {
  if (!object(value) || typeof value.label !== "string" || typeof value.metricKey !== "string"
    || (value.aggregation !== "avg" && value.aggregation !== "sum")) return false;
  for (const key of ["displaySuffix", "averageOrderValueCurrency", "denominatorKey", "dqlQuery", "drilldownQuery", "drilldownHistoryQuery", "drilldownDimensionQuery", "drilldownDimensionFirstField", "drilldownDimensionSecondField", "drilldownDimensionFirstLabel", "drilldownDimensionSecondLabel", "drilldownLinkTemplate", "exploreAppPath", "repoUrl", "appFilterField", "appFilterValue"]) {
    if (!optional(value[key], "string")) return false;
  }
  for (const key of ["warningThreshold", "criticalThreshold", "thresholdBucketHours", "averageOrderValue"]) {
    if (!optional(value[key], "number")) return false;
  }
  if ((typeof value.averageOrderValue === "number" && value.averageOrderValue <= 0)
    || (typeof value.averageOrderValueCurrency === "string" && !/^[A-Za-z]{3}$/.test(value.averageOrderValueCurrency.trim()))) return false;
  if (!optional(value.isTraffic, "boolean")) return false;
  if (value.type !== undefined && (typeof value.type !== "string" || !["single", "ratio", "dql"].includes(value.type))) return false;
  if (value.displayUnit !== undefined && (typeof value.displayUnit !== "string" || !["raw", "ms", "ns->ms", "µs->ms", "pct", "count", "cls"].includes(value.displayUnit))) return false;
  if (value.drilldownDimensionDisplayUnit !== undefined && (typeof value.drilldownDimensionDisplayUnit !== "string" || !["raw", "ms", "ns->ms", "µs->ms", "pct", "count", "cls"].includes(value.drilldownDimensionDisplayUnit))) return false;
  return value.dimensionConfig === undefined || (object(value.dimensionConfig)
    && typeof value.dimensionConfig.dimensions === "string" && optional(value.dimensionConfig.label, "string"));
}

function validAppLink(value: unknown): value is AppLink {
  return object(value) && typeof value.label === "string" && typeof value.appPath === "string"
    && typeof value.docsUrl === "string" && typeof value.enabled === "boolean";
}

export function parsePersonaExport(text: string, builtInIds: readonly string[]): PersonaExport {
  const data: unknown = JSON.parse(text);
  if (!object(data) || data.format !== "navigatoriq-persona" || data.version !== 1
    || !object(data.persona) || !object(data.settings)) throw new Error("Not a supported NavigatorIQ persona file.");
  const persona = data.persona;
  const settings = data.settings;
  if (typeof persona.id !== "string" || !persona.id || typeof persona.label !== "string" || !persona.label.trim()
    || typeof persona.icon !== "string" || typeof persona.description !== "string" || typeof persona.tabSummary !== "string"
    || (persona.basePersonaId !== undefined && (typeof persona.basePersonaId !== "string" || !builtInIds.includes(persona.basePersonaId)))) {
    throw new Error("The persona definition is invalid or references an unknown built-in persona.");
  }
  if (!Array.isArray(settings.appLinks) || !settings.appLinks.every(validAppLink)
    || !object(settings.thresholds) || !Object.values(settings.thresholds).every((v) => typeof v === "number" && Number.isFinite(v))
    || !Array.isArray(settings.heatMetrics) || !settings.heatMetrics.every(validMetric)
    || !optional(settings.appName, "string")) {
    throw new Error("The persona configuration is invalid.");
  }
  return {
    format: "navigatoriq-persona",
    version: 1,
    persona: {
      id: persona.id, label: persona.label.trim(), icon: persona.icon,
      description: persona.description, tabSummary: persona.tabSummary,
      ...(typeof persona.basePersonaId === "string" ? { basePersonaId: persona.basePersonaId } : {}),
    },
    settings: {
      appLinks: settings.appLinks,
      thresholds: settings.thresholds,
      heatMetrics: settings.heatMetrics,
      ...(typeof settings.appName === "string" ? { appName: settings.appName } : {}),
    },
  };
}
