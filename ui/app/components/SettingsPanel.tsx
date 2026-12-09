import { PopupWindow, PopupCloseButton } from "./PopupWindow";
import React, { useState, useCallback, useRef, useEffect, useMemo } from "react";
import type { PersonaId, SavedSettings, HeatMetricConfig, MetricDisplayUnit, PersonaDef, PersonaSettings, DimensionConfig } from "../types";
import { PERSONAS, DEFAULT_APP_LINKS, DEFAULT_HEAT_METRICS, APP_VERSION, DIMENSION_PRESETS, resolvePersonaHeatMetrics } from "../constants";
import { resolveFtrLink } from "../ftrLinks";
import { parsePersonaExport } from "../personaTransfer";
import { DEFAULT_HEALTH_SCORE_THRESHOLDS } from "../intelligence";
import type { PersonaExport } from "../personaTransfer";
import { ManageWatchpoints } from "./WatchpointViews";

interface SettingsPanelProps {
  settings: SavedSettings;
  onSave: (settings: SavedSettings) => void;
  onClose: () => void;
}

type SettingsTab = "hotness" | "personas" | "general" | "watchpoints";

const INPUT_STYLE: React.CSSProperties = {
  background: "rgba(255,255,255,0.06)",
  border: "1px solid rgba(255,255,255,0.15)",
  borderRadius: 6,
  color: "#fff",
  fontSize: 12,
  padding: "5px 8px",
  outline: "none",
  width: "100%",
};
const LABEL_STYLE: React.CSSProperties = {
  fontSize: 11,
  color: "rgba(255,255,255,0.45)",
  marginBottom: 3,
  display: "block",
};
const PERSONA_ACTION_STYLE: React.CSSProperties = {
  background: "rgba(69,137,255,0.12)",
  border: "1px solid rgba(69,137,255,0.3)",
  borderRadius: 6,
  color: "#a9c9ff",
  padding: "5px 10px",
  fontSize: 12,
  cursor: "pointer",
};


const AGG_OPTIONS: { value: "avg" | "sum"; label: string }[] = [
  { value: "avg", label: "avg" },
  { value: "sum", label: "sum" },
];

const UNIT_OPTIONS: { value: MetricDisplayUnit; label: string }[] = [
  { value: "raw", label: "Raw value" },
  { value: "ms", label: "Milliseconds (no conversion)" },
  { value: "ns->ms", label: "Nanoseconds → ms" },
  { value: "µs->ms", label: "Microseconds → ms" },
  { value: "pct", label: "Percent (%)" },
  { value: "count", label: "Count / Integer" },
];

function CustomSelect<T extends string | number>({ value, onChange, options }: {
  value: T;
  onChange: (val: T) => void;
  options: { value: T; label: string }[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);
  const selected = options.find((o) => o.value === value);
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        onClick={() => setOpen((v) => !v)}
        style={{ ...INPUT_STYLE, cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{selected?.label ?? String(value)}</span>
        <span style={{ fontSize: 9, opacity: 0.55, flexShrink: 0 }}>{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div style={{ position: "absolute", top: "calc(100% + 4px)", left: 0, right: 0, background: "#0f1422", border: "1px solid rgba(69,137,255,0.25)", borderRadius: 8, padding: 4, zIndex: 10000, boxShadow: "0 8px 32px rgba(0,0,0,0.7)", minWidth: "100%" }}>
          {options.map((o) => (
            <button
              key={String(o.value)}
              onClick={() => { onChange(o.value); setOpen(false); }}
              style={{ display: "block", width: "100%", padding: "7px 10px", background: o.value === value ? "rgba(69,137,255,0.15)" : "transparent", border: "none", borderRadius: 6, color: o.value === value ? "#7ab4ff" : "rgba(255,255,255,0.82)", fontSize: 12, fontWeight: o.value === value ? 600 : 400, cursor: "pointer", textAlign: "left" }}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const TYPE_MODES = [
  { value: "single", label: "Single" },
  { value: "ratio",  label: "A÷B" },
  { value: "dql",    label: "DQL" },
] as const;

const DQL_EXAMPLE = `fetch user.events, from:\${from}, to:\${to}
| filter view.detected_name == "/" or view.detected_name == "/orange-booking-payment.jsf"
| fieldsAdd slot = bin(start_time, \${interval})
| summarize steps = collectDistinct(view.detected_name), by: {dt.rum.session.id, slot}
| summarize
    total = countIf(iAny(steps[] == "/")),
    conv  = countIf(iAny(steps[] == "/orange-booking-payment.jsf")),
    by: {slot}
| fieldsAdd value = if(total > 0, toDouble(conv) / toDouble(total) * 100.0, else: 0.0)
| sort slot asc`;

function HeatMetricRow({ metric, index, onChange, onRemove }: { metric: HeatMetricConfig; index: number; onChange: (i: number, m: HeatMetricConfig) => void; onRemove: (i: number) => void }) {
  const mode = metric.type ?? "single";
  const setMode = (t: "single" | "ratio" | "dql") => onChange(index, { ...metric, type: t });
  const [showDqlHelp, setShowDqlHelp] = useState(false);
  const isHourly = (metric.thresholdBucketHours ?? 0) > 0;
  const ftrLinkPreview = resolveFtrLink(metric.drilldownLinkTemplate, "Selected app", "https://example.invalid");
  const ftrLinkError = ftrLinkPreview && "error" in ftrLinkPreview ? ftrLinkPreview.error : undefined;

  return (
    <div style={{ background: "rgba(255,120,30,0.04)", borderRadius: 8, border: "1px solid rgba(255,120,30,0.15)", padding: "10px 12px", marginBottom: 0 }}>
      <div style={{ display: "grid", gridTemplateColumns: "auto 1fr auto auto", alignItems: "center", marginBottom: 8 }}>
        <div title="Drag to reorder" style={{ color: "rgba(255,255,255,0.2)", fontSize: 13, padding: "0 6px 0 0", cursor: "grab", userSelect: "none", letterSpacing: "-3px" }}>⋮⋮</div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div
            title={metric.isTraffic ? "Traffic (neutral)" : "Performance metric"}
            onClick={() => onChange(index, { ...metric, isTraffic: !metric.isTraffic })}
            style={{ width: 10, height: 10, borderRadius: 2, background: metric.isTraffic ? "#4589FF" : "#FF8C42", cursor: "pointer", flexShrink: 0 }}
          />
          <input
            value={metric.label}
            onChange={(e) => onChange(index, { ...metric, label: e.target.value })}
            placeholder="Metric Label"
            style={{ ...INPUT_STYLE, fontWeight: 600, fontSize: 13 }}
          />
        </div>
        <div style={{ display: "flex", gap: 2, marginLeft: 8 }}>
          {TYPE_MODES.map((m) => (
            <button key={m.value} onClick={() => setMode(m.value)}
              style={{ background: mode === m.value ? "rgba(69,137,255,0.15)" : "rgba(255,255,255,0.06)", border: `1px solid ${mode === m.value ? "rgba(69,137,255,0.4)" : "rgba(255,255,255,0.12)"}`, borderRadius: 4, color: mode === m.value ? "#4589FF" : "rgba(255,255,255,0.4)", fontSize: 11, padding: "3px 8px", cursor: "pointer" }}>
              {m.label}
            </button>
          ))}
        </div>
        <button onClick={() => onRemove(index)} style={{ background: "rgba(194,25,48,0.15)", border: "1px solid rgba(194,25,48,0.3)", color: "#ff6b7a", borderRadius: 4, padding: "3px 8px", fontSize: 11, cursor: "pointer", marginLeft: 4 }}>Remove</button>
      </div>

      {mode === "dql" ? (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 4 }}>
            <label style={{ ...LABEL_STYLE, marginBottom: 0 }}>DQL Query</label>
            <button
              onClick={() => setShowDqlHelp((v) => !v)}
              title="Show conversion rate example"
              style={{ background: showDqlHelp ? "rgba(69,137,255,0.15)" : "rgba(255,255,255,0.06)", border: `1px solid ${showDqlHelp ? "rgba(69,137,255,0.4)" : "rgba(255,255,255,0.12)"}`, borderRadius: "50%", color: showDqlHelp ? "#4589FF" : "rgba(255,255,255,0.4)", fontSize: 10, width: 16, height: 16, cursor: "pointer", lineHeight: "14px", padding: 0, flexShrink: 0 }}>?</button>
          </div>
          {showDqlHelp && (
            <div style={{ background: "rgba(0,0,0,0.3)", border: "1px solid rgba(69,137,255,0.2)", borderRadius: 6, padding: "8px 10px", marginBottom: 6 }}>
              <div style={{ fontSize: 10, color: "rgba(69,137,255,0.8)", marginBottom: 4, fontWeight: 600 }}>Conversion Rate Example</div>
              <pre style={{ margin: 0, fontSize: 10, color: "rgba(255,255,255,0.65)", fontFamily: "monospace", lineHeight: 1.6, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{DQL_EXAMPLE}</pre>
              <button
                onClick={() => { onChange(index, { ...metric, dqlQuery: DQL_EXAMPLE }); setShowDqlHelp(false); }}
                style={{ marginTop: 6, background: "rgba(69,137,255,0.12)", border: "1px solid rgba(69,137,255,0.3)", borderRadius: 4, color: "#4589FF", fontSize: 10, padding: "3px 8px", cursor: "pointer" }}>
                Use this example
              </button>
            </div>
          )}
          <textarea
            value={metric.dqlQuery ?? ""}
            onChange={(e) => onChange(index, { ...metric, dqlQuery: e.target.value })}
            placeholder="Write a DQL query that outputs records with a 'value' field ordered by time. Use ${from}, ${to}, ${interval} as placeholders."
            rows={7}
            style={{ ...INPUT_STYLE, fontFamily: "monospace", fontSize: 11, resize: "vertical", lineHeight: 1.5 }}
          />
          <div style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", marginTop: 4 }}>
            Placeholders <code style={{ color: "rgba(255,180,80,0.7)" }}>${"{from}"}</code> <code style={{ color: "rgba(255,180,80,0.7)" }}>${"{to}"}</code> <code style={{ color: "rgba(255,180,80,0.7)" }}>${"{interval}"}</code> are substituted automatically — <code style={{ color: "rgba(255,180,80,0.7)" }}>from:</code>/<code style={{ color: "rgba(255,180,80,0.7)" }}>to:</code> are also injected on the <code style={{ color: "rgba(255,180,80,0.7)" }}>fetch</code> line if omitted.
            Output must have a <code style={{ color: "rgba(255,180,80,0.7)" }}>value</code> field per row ordered by time. If the metric doesn't appear, test in a Notebook first to confirm the query returns rows.
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
            <label style={{ ...LABEL_STYLE, marginBottom: 0, whiteSpace: "nowrap" }}>Unit suffix</label>
            <input
              value={metric.displaySuffix ?? ""}
              onChange={(e) => onChange(index, { ...metric, displaySuffix: e.target.value })}
              placeholder="e.g. %  ms  req/s"
              style={{ ...INPUT_STYLE, width: 100, marginBottom: 0 }}
            />
            <span style={{ fontSize: 10, color: "rgba(255,255,255,0.25)" }}>Appended to displayed values (27 → 27%)</span>
          </div>
        </div>
      ) : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 80px 140px", gap: 8 }}>
            <div>
              <label style={LABEL_STYLE}>{mode === "ratio" ? "Numerator Key" : "Grail Metric Key"}</label>
              <input
                value={metric.metricKey}
                onChange={(e) => onChange(index, { ...metric, metricKey: e.target.value })}
                placeholder="dt.service.request.failure_count"
                style={INPUT_STYLE}
              />
            </div>
            <div>
              <label style={LABEL_STYLE}>Aggregation</label>
              <CustomSelect<"avg" | "sum">
                value={metric.aggregation}
                onChange={(val) => onChange(index, { ...metric, aggregation: val })}
                options={AGG_OPTIONS}
              />
            </div>
            <div>
              <label style={LABEL_STYLE}>Display Unit</label>
              <CustomSelect<string>
                value={metric.displayUnit ?? "raw"}
                onChange={(val) => onChange(index, { ...metric, displayUnit: val as MetricDisplayUnit })}
                options={UNIT_OPTIONS}
              />
            </div>
          </div>
          {mode === "ratio" && (
            <div style={{ marginTop: 8 }}>
              <label style={LABEL_STYLE}>Denominator Key</label>
              <input
                value={metric.denominatorKey ?? ""}
                onChange={(e) => onChange(index, { ...metric, denominatorKey: e.target.value })}
                placeholder="dt.service.request.count"
                style={INPUT_STYLE}
              />
              <div style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", marginTop: 4 }}>Result = (numerator ÷ denominator) × 100 — displayed as %</div>
            </div>
          )}
        </>
      )}

      {/* ── Thresholds & Next Steps Link ── */}
      <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid rgba(255,255,255,0.06)" }}>
        <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.3)", marginBottom: 8 }}>Thresholds & Navigation</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 8 }}>
          <div>
            <label style={{ ...LABEL_STYLE, color: "rgba(245,158,11,0.7)" }}>⚠ Warning threshold</label>
            <input
              type="number"
              value={metric.warningThreshold ?? ""}
              min={0}
              placeholder="e.g. 50"
              onChange={(e) => onChange(index, { ...metric, warningThreshold: e.target.value === "" ? undefined : Number(e.target.value) })}
              style={INPUT_STYLE}
            />
          </div>
          <div>
            <label style={{ ...LABEL_STYLE, color: "rgba(239,68,68,0.7)" }}>🔴 Critical threshold</label>
            <input
              type="number"
              value={metric.criticalThreshold ?? ""}
              min={0}
              placeholder="e.g. 100"
              onChange={(e) => onChange(index, { ...metric, criticalThreshold: e.target.value === "" ? undefined : Number(e.target.value) })}
              style={INPUT_STYLE}
            />
          </div>
          <div>
            <label style={LABEL_STYLE}>Explore App Path</label>
            <input
              value={metric.exploreAppPath ?? ""}
              onChange={(e) => onChange(index, { ...metric, exploreAppPath: e.target.value || undefined })}
              placeholder="dynatrace.distributedtracing"
              style={INPUT_STYLE}
            />
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div
            onClick={() => onChange(index, { ...metric, thresholdBucketHours: isHourly ? undefined : 1 })}
            style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}
          >
            <div style={{ width: 28, height: 14, borderRadius: 7, background: isHourly ? "rgba(255,120,30,0.5)" : "rgba(255,255,255,0.1)", border: `1px solid ${isHourly ? "rgba(255,120,30,0.8)" : "rgba(255,255,255,0.2)"}`, position: "relative", transition: "all 0.15s", flexShrink: 0 }}>
              <div style={{ position: "absolute", top: 2, left: isHourly ? 14 : 2, width: 8, height: 8, borderRadius: "50%", background: isHourly ? "#FF8C42" : "rgba(255,255,255,0.35)", transition: "left 0.15s" }} />
            </div>
            <span style={{ fontSize: 11, color: isHourly ? "#FF8C42" : "rgba(255,255,255,0.4)", fontWeight: isHourly ? 600 : 400 }}>Hourly count metric</span>
          </div>
          {isHourly && (
            <span style={{ fontSize: 10, color: "rgba(255,180,60,0.8)", lineHeight: 1.4 }}>
              Thresholds are defined per hour — auto-scaled for the active bucket interval (÷2 at 30 min, ÷12 at 5 min, etc.)
            </span>
          )}
        </div>
      </div>

      {/* ── Dimension Configuration for "Follow the Red" ── */}
      <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid rgba(255,255,255,0.06)" }}>
        <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.3)", marginBottom: 8 }}>Follow the Red — Dimension Split</div>
        <div style={{ marginBottom: 10 }}>
          <label htmlFor={`ftr-link-${index}`} style={LABEL_STYLE}>FTR Link Template (optional)</label>
          <input
            id={`ftr-link-${index}`}
            value={metric.drilldownLinkTemplate ?? ""}
            onChange={(e) => onChange(index, { ...metric, drilldownLinkTemplate: e.target.value })}
            placeholder="my.mobile.navigation.app/?app=${row}"
            aria-invalid={!!ftrLinkError}
            aria-describedby={ftrLinkError ? `ftr-link-error-${index}` : undefined}
            style={INPUT_STYLE}
          />
          <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginTop: 4 }}>
            Overrides only the FTR row&apos;s Open in Dynatrace button. Use an app-relative path and {"${row}"} for the URL-encoded row name.
            The current tenant is used automatically. Leave blank for existing behavior; Explore App Path is unchanged.
          </div>
          {ftrLinkError && <div id={`ftr-link-error-${index}`} role="alert" style={{ fontSize: 11, color: "#F87171", marginTop: 4 }}>{ftrLinkError}</div>}
        </div>
        <div>
          <label style={LABEL_STYLE}>Dimensions (comma-separated)</label>
          <input
            value={metric.dimensionConfig?.dimensions ?? ""}
            onChange={(e) => onChange(index, { 
              ...metric, 
              dimensionConfig: { 
                dimensions: e.target.value,
                label: metric.dimensionConfig?.label
              }
            })}
            placeholder="e.g. dt.entity.service or frontend.name, page.name"
            style={INPUT_STYLE}
          />
          <div style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", marginTop: 4 }}>Standard metrics show a separate section for each dimension. Custom drill-down DQL keeps its own grouping.</div>
          
          {/* Preset suggestions if available for this metric */}
          {(() => {
            const presets = DIMENSION_PRESETS[metric.metricKey] ?? [];
            if (presets.length > 0) {
              return (
                <div style={{ marginTop: 6, display: "flex", flexWrap: "wrap", gap: 4 }}>
                  {presets.map((preset, i) => (
                    <button
                      key={i}
                      onClick={() => onChange(index, { 
                        ...metric, 
                        dimensionConfig: { 
                          dimensions: preset.dimensions,
                          label: preset.label
                        }
                      })}
                      style={{ background: "rgba(69,137,255,0.1)", border: "1px solid rgba(69,137,255,0.3)", color: "rgba(69,137,255,0.8)", borderRadius: 4, padding: "3px 8px", fontSize: 10, cursor: "pointer", transition: "all 0.15s" }}
                      title="Click to use this preset"
                    >
                      {preset.label || preset.dimensions.slice(0, 30) + (preset.dimensions.length > 30 ? "…" : "")}
                    </button>
                  ))}
                </div>
              );
            }
            return null;
          })()}
        </div>
        <div style={{ marginTop: 8 }}>
          <label style={LABEL_STYLE}>Dimension Label (optional)</label>
          <input
            value={metric.dimensionConfig?.label ?? ""}
            onChange={(e) => onChange(index, { 
              ...metric, 
              dimensionConfig: { 
                dimensions: metric.dimensionConfig?.dimensions ?? "",
                label: e.target.value || undefined
              }
            })}
            placeholder="e.g. by Service & Handler"
            style={INPUT_STYLE}
          />
          <div style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", marginTop: 4 }}>Display name for this dimension split in the UI</div>
        </div>
        {mode !== "dql" && <div style={{ marginTop: 12 }}>
          <div style={LABEL_STYLE}>Dimension popup charts</div>
          <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginBottom: 6 }}>
            Enter fields available on this metric. Frontend metrics use user.events fields; other metrics use metric dimensions. Defaults may be unavailable if your telemetry lacks those fields.
          </div>
          <div style={{ display: "flex", gap: 8, marginBottom: 6 }}>
            <input aria-label="First chart dimension field" value={metric.drilldownDimensionFirstField ?? ""} onChange={(e) => onChange(index, { ...metric, drilldownDimensionFirstField: e.target.value })} placeholder="First field (geo.country.iso_code)" style={INPUT_STYLE} />
            <input aria-label="Second chart dimension field" value={metric.drilldownDimensionSecondField ?? ""} onChange={(e) => onChange(index, { ...metric, drilldownDimensionSecondField: e.target.value })} placeholder="Second field (browser.name)" style={INPUT_STYLE} />
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <input aria-label="First chart dimension label" value={metric.drilldownDimensionFirstLabel ?? ""} onChange={(e) => onChange(index, { ...metric, drilldownDimensionFirstLabel: e.target.value })} placeholder="First chart label" style={INPUT_STYLE} />
            <input aria-label="Second chart dimension label" value={metric.drilldownDimensionSecondLabel ?? ""} onChange={(e) => onChange(index, { ...metric, drilldownDimensionSecondLabel: e.target.value })} placeholder="Second chart label" style={INPUT_STYLE} />
          </div>
        </div>}
        {mode === "dql" && (
          <div style={{ marginTop: 8 }}>
            <label style={LABEL_STYLE}>Drill-down DQL (optional)</label>
            <textarea
              value={metric.drilldownQuery ?? ""}
              onChange={(e) => onChange(index, { ...metric, drilldownQuery: e.target.value || undefined })}
              placeholder="Return one row per group with displayName and value fields"
              rows={4}
              style={{ ...INPUT_STYLE, fontFamily: "monospace", fontSize: 11, resize: "vertical", lineHeight: 1.5 }}
            />
            <div style={{ fontSize: 10, color: "rgba(255,255,255,0.3)", marginTop: 4 }}>
              Return a text <code>displayName</code> and numeric <code>value</code> for each group. Use ${"{from}"}, ${"{to}"}, and ${"{interval}"} for the selected timeframe.
              Mobile session counts with the <code>frontend.name</code> dimension are supported automatically.
            </div>
            <label style={{ ...LABEL_STYLE, marginTop: 12 }}>Per-row history DQL (optional)</label>
            <textarea value={metric.drilldownHistoryQuery ?? ""}
              onChange={(e) => onChange(index, { ...metric, drilldownHistoryQuery: e.target.value || undefined })}
              placeholder="Return one timeseries row with value and timeframe"
              rows={4} style={{ ...INPUT_STYLE, fontFamily: "monospace", fontSize: 11, resize: "vertical", lineHeight: 1.5 }} />
            <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginTop: 4 }}>
              Use ${"{row}"} as a DQL string literal for the selected displayName, plus ${"{from}"}, ${"{to}"}, and ${"{interval}"}.
              Return one complete, evenly spaced <code>value</code> array and its <code>timeframe</code>; specify explicit zero defaults if appropriate.
            </div>
            <label style={{ ...LABEL_STYLE, marginTop: 12 }}>Per-row dimension DQL (optional)</label>
            <textarea value={metric.drilldownDimensionQuery ?? ""}
              onChange={(e) => onChange(index, { ...metric, drilldownDimensionQuery: e.target.value || undefined })}
              placeholder="Return country, os and value; or numerator and denominator for session rates"
              rows={4} style={{ ...INPUT_STYLE, fontFamily: "monospace", fontSize: 11, resize: "vertical", lineHeight: 1.5 }} />
            <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginTop: 4 }}>
              Use ${"{row}"}, ${"{from}"}, and ${"{to}"}; return two dimensions aliased as country and os, and an additive non-negative numeric value.
              For session percentages, return numeric numerator (affected sessions) and denominator (all sessions) instead of value.
              Rates are calculated after grouping; the donut shows total-session share.
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <input value={metric.drilldownDimensionFirstLabel ?? ""} onChange={(e) => onChange(index, { ...metric, drilldownDimensionFirstLabel: e.target.value || undefined })} placeholder="First dimension label (Country)" style={INPUT_STYLE} />
              <input value={metric.drilldownDimensionSecondLabel ?? ""} onChange={(e) => onChange(index, { ...metric, drilldownDimensionSecondLabel: e.target.value || undefined })} placeholder="Second dimension label (Operating system)" style={INPUT_STYLE} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function SettingsPanel({ settings, onSave, onClose }: SettingsPanelProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>("hotness");
  const [activePersona, setActivePersona] = useState<PersonaId>(PERSONAS[0].id);
  const [draft, setDraft] = useState<SavedSettings>(() => JSON.parse(JSON.stringify(settings)));
  const [hasChanges, setHasChanges] = useState(false);
  const [newPersonaIcon, setNewPersonaIcon] = useState("👤");
  const [newPersonaName, setNewPersonaName] = useState("");
  const [newPersonaDesc, setNewPersonaDesc] = useState("");
  const [dragSrcIdx, setDragSrcIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [renameId, setRenameId] = useState<PersonaId | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [transferMessage, setTransferMessage] = useState("");
  const importRef = useRef<HTMLInputElement>(null);

  const markDirty = useCallback(() => setHasChanges(true), []);

  const allPersonas = useMemo<PersonaDef[]>(
    () => [...PERSONAS.map((p) => ({ ...p, label: draft.personaLabels?.[p.id] ?? p.label })), ...(draft.customPersonas ?? [])],
    [draft.customPersonas, draft.personaLabels]
  );

  const renamePersona = () => {
    const label = renameValue.trim();
    if (!renameId || !label) return;
    setDraft((prev) => PERSONAS.some((p) => p.id === renameId)
      ? { ...prev, personaLabels: { ...prev.personaLabels, [renameId]: label } }
      : { ...prev, customPersonas: prev.customPersonas?.map((p) => p.id === renameId ? { ...p, label } : p) });
    setRenameId(null);
    markDirty();
  };

  const exportPersona = (persona: PersonaDef) => {
    const builtIn = PERSONAS.some((p) => p.id === persona.id);
    const saved = draft.personas[persona.id];
    const data: PersonaExport = {
      format: "navigatoriq-persona",
      version: 1,
      persona: { ...persona, basePersonaId: builtIn ? persona.id : persona.basePersonaId },
      settings: {
        appLinks: saved?.appLinks ?? DEFAULT_APP_LINKS[persona.id] ?? [],
        thresholds: saved?.thresholds ?? {},
        heatMetrics: resolvePersonaHeatMetrics(persona.id, saved?.heatMetrics),
      },
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `NavigatorIQ-persona-${persona.label.replace(/[^a-z0-9_-]+/gi, "-")}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setTransferMessage("Persona exported, including any unsaved settings.");
  };

  const importPersona = async (file: File) => {
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error("The persona file exceeds 2 MB.");
      const imported = parsePersonaExport(await file.text(), PERSONAS.map((p) => p.id));
      const id = `custom_${crypto.randomUUID()}`;
      const def = { ...imported.persona, id };
      setDraft((prev) => ({
        ...prev,
        customPersonas: [...(prev.customPersonas ?? []), def],
        sharedPersonaSettings: { ...prev.sharedPersonaSettings, [id]: imported.settings },
        personas: { ...prev.personas, [id]: imported.settings },
      }));
      setTransferMessage(`Imported "${def.label}" as a new shared persona. Save Changes to publish it.`);
      markDirty();
    } catch (error) {
      setTransferMessage(`Import failed: ${error instanceof Error ? error.message : "Could not read the file."}`);
    }
  };

  const addCustomPersona = () => {
    if (!newPersonaName.trim()) return;
    const id = `custom_${Date.now()}`;
    const def: PersonaDef = {
      id,
      label: newPersonaName.trim(),
      icon: newPersonaIcon.trim() || "👤",
      description: newPersonaDesc.trim() || newPersonaName.trim(),
      tabSummary: newPersonaDesc.trim() || `${newPersonaName.trim()} persona`,
    };
    setDraft((prev) => ({ ...prev, customPersonas: [...(prev.customPersonas ?? []), def] }));
    setNewPersonaIcon("👤");
    setNewPersonaName("");
    setNewPersonaDesc("");
    markDirty();
  };

  const removePersona = (id: string) => {
    setDraft((prev) => {
      const customPersonas = (prev.customPersonas ?? []).filter((p) => p.id !== id);
      const personas = { ...prev.personas };
      delete personas[id];
      const sharedPersonaSettings = { ...prev.sharedPersonaSettings };
      delete sharedPersonaSettings[id];
      return { ...prev, customPersonas, personas, sharedPersonaSettings };
    });
    if (activePersona === id) setActivePersona(PERSONAS[0].id);
    markDirty();
  };

  const getPersonaHeatMetrics = (personaId: PersonaId): HeatMetricConfig[] =>
    resolvePersonaHeatMetrics(personaId, draft.personas[personaId]?.heatMetrics);

  const updatePersonaHeatMetrics = (personaId: PersonaId, metrics: HeatMetricConfig[]) => {
    setDraft((prev) => ({
      ...prev,
      personas: {
        ...prev.personas,
        [personaId]: { ...prev.personas[personaId], heatMetrics: metrics } as PersonaSettings,
      },
    }));
    markDirty();
  };

  const addHeatMetric = (personaId: PersonaId) => {
    const metrics = [...getPersonaHeatMetrics(personaId), { label: "New Metric", metricKey: "", aggregation: "avg" as const, displayUnit: "raw" as MetricDisplayUnit }];
    updatePersonaHeatMetrics(personaId, metrics);
  };

  const resetPersonaHeatMetrics = (personaId: PersonaId) => {
    updatePersonaHeatMetrics(personaId, [...(draft.sharedPersonaSettings?.[personaId]?.heatMetrics ?? DEFAULT_HEAT_METRICS[personaId] ?? [])]);
  };

  const handleSave = () => {
    onSave(draft);
    setHasChanges(false);
    onClose();
  };

  const tabStyle = (tab: SettingsTab): React.CSSProperties => ({
    padding: "8px 16px",
    borderRadius: 6,
    cursor: "pointer",
    fontSize: 13,
    fontWeight: activeTab === tab ? 700 : 400,
    color: activeTab === tab ? "#fff" : "rgba(255,255,255,0.55)",
    background: activeTab === tab ? "rgba(69,137,255,0.2)" : "transparent",
    border: `1px solid ${activeTab === tab ? "rgba(69,137,255,0.5)" : "transparent"}`,
    transition: "all 0.15s",
  });

  const personaTabStyle = (id: PersonaId): React.CSSProperties => ({
    padding: "6px 10px",
    borderRadius: 5,
    cursor: "pointer",
    fontSize: 12,
    fontWeight: activePersona === id ? 600 : 400,
    color: activePersona === id ? "#fff" : "rgba(255,255,255,0.5)",
    background: activePersona === id ? "rgba(69,137,255,0.15)" : "transparent",
    border: "none",
    textAlign: "left",
    width: "100%",
    display: "flex",
    alignItems: "center",
    gap: 6,
  });

  const activePersonaDef = allPersonas.find((p) => p.id === activePersona) ?? PERSONAS[0];

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 99997, background: "rgba(0,0,0,0.75)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
      <PopupWindow style={{ background: "#0f1422", border: "1px solid rgba(69,137,255,0.25)", borderRadius: 14, width: "100%", maxWidth: 860, maxHeight: "90vh", display: "flex", flexDirection: "column", boxShadow: "0 24px 80px rgba(0,0,0,0.8)", overflow: "hidden" }}>
        {/* Header */}
        <div style={{ padding: "20px 28px", borderBottom: "1px solid rgba(255,255,255,0.08)", display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: "#fff" }}>⚙️ NavigatorIQ Launcher Settings</h2>
            <p style={{ margin: "4px 0 0", fontSize: 12, color: "rgba(255,255,255,0.45)" }}>Customize metrics and general preferences</p>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {hasChanges && (
              <button onClick={handleSave} style={{ background: "linear-gradient(135deg,#4589FF 0%,#1e5de0 100%)", border: "1px solid #4589FF", borderRadius: 8, color: "#fff", fontSize: 13, fontWeight: 700, padding: "8px 20px", cursor: "pointer" }}>
                Save Changes
              </button>
            )}
            <PopupCloseButton onClick={onClose} style={{ background: "rgba(128,128,128,0.15)", border: "1px solid rgba(128,128,128,0.25)", borderRadius: 8, color: "rgba(255,255,255,0.7)", fontSize: 13, padding: "8px 16px", cursor: "pointer" }}>
              {hasChanges ? "Discard" : "Close"}
            </PopupCloseButton>
          </div>
        </div>

        {/* Tab bar */}
        <div style={{ padding: "12px 28px", borderBottom: "1px solid rgba(255,255,255,0.06)", display: "flex", gap: 12, flexShrink: 0, alignItems: "center" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flex: 1 }}>
            <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(69,137,255,0.6)", whiteSpace: "nowrap" }}>Personal</span>
            <button style={tabStyle("hotness")} onClick={() => setActiveTab("hotness")}>📊 Metrics</button>
            <button style={tabStyle("general")} onClick={() => setActiveTab("general")}>⚙️ General</button>
            <button style={tabStyle("watchpoints")} onClick={() => setActiveTab("watchpoints")}>Watchpoints</button>
          </div>
          <div style={{ width: 1, height: 20, background: "rgba(255,255,255,0.1)", flexShrink: 0 }} />
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,180,0,0.7)", whiteSpace: "nowrap" }}>All Users</span>
            <button style={tabStyle("personas")} onClick={() => setActiveTab("personas")}>👤 Personas</button>
          </div>
        </div>

        {/* Content */}
        <div style={{ flex: 1, overflow: "hidden", display: "flex" }}>
          {activeTab === "hotness" && (
            <div style={{ width: 160, borderRight: "1px solid rgba(255,255,255,0.06)", padding: "12px 8px", display: "flex", flexDirection: "column", gap: 2, flexShrink: 0, overflowY: "auto" }}>
              <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "rgba(255,255,255,0.3)", padding: "4px 10px", marginBottom: 4 }}>Persona</div>
              {allPersonas.map((p) => (
                <button key={p.id} style={personaTabStyle(p.id)} onClick={() => setActivePersona(p.id)}>
                  <span>{p.icon}</span>
                  <span>{p.label}</span>
                </button>
              ))}
            </div>
          )}

          <div style={{ flex: 1, overflowY: "auto", padding: "20px 24px" }}>
            {activeTab === "watchpoints" && <ManageWatchpoints />}
            {activeTab === "hotness" && (
              <div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
                  <div>
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: "#fff" }}>{activePersonaDef.icon} {activePersonaDef.label} — Metrics</h3>
                    <p style={{ margin: "4px 0 0", fontSize: 12, color: "rgba(255,255,255,0.45)" }}>
                      Configured here once, these metrics drive <strong style={{ color: "rgba(255,255,255,0.7)" }}>both</strong> the heat strip (Z-score per bucket) and the assessment panel (average over the full timeframe vs. the thresholds you set below).
                      {activePersona === "digital" && <span style={{ color: "rgba(255,180,60,0.9)" }}> Digital also uses RUM event data as a fallback when no Grail metrics return results.</span>}
                      {activePersona === "security" && <span style={{ color: "rgba(255,180,60,0.9)" }}> Security also uses attack event data as a fallback when no Grail metrics return results.</span>}
                    </p>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span style={{ fontSize: 11, color: "rgba(255,255,255,0.25)", marginRight: 4 }}>⠿ drag to reorder</span>
                    <button onClick={() => resetPersonaHeatMetrics(activePersona)} style={{ background: "rgba(128,128,128,0.1)", border: "1px solid rgba(128,128,128,0.2)", borderRadius: 6, color: "rgba(255,255,255,0.6)", fontSize: 12, padding: "5px 12px", cursor: "pointer" }}>Reset to defaults</button>
                    <button onClick={() => addHeatMetric(activePersona)} style={{ background: "rgba(255,120,30,0.1)", border: "1px solid rgba(255,120,30,0.3)", borderRadius: 6, color: "#FF8C42", fontSize: 12, padding: "5px 12px", cursor: "pointer" }}>+ Add Metric</button>
                  </div>
                </div>
                <>
                  {getPersonaHeatMetrics(activePersona).map((metric, i) => {
                    const hm = getPersonaHeatMetrics(activePersona);
                    const isOver = dragOverIdx === i && dragSrcIdx !== null && dragSrcIdx !== i;
                    return (
                      <div
                        key={`${activePersona}-${i}`}
                        draggable
                        onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; setDragSrcIdx(i); }}
                        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (dragOverIdx !== i) setDragOverIdx(i); }}
                        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOverIdx(null); }}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (dragSrcIdx !== null && dragSrcIdx !== i) {
                            const next = [...hm];
                            const [removed] = next.splice(dragSrcIdx, 1);
                            next.splice(i, 0, removed);
                            updatePersonaHeatMetrics(activePersona, next);
                          }
                          setDragSrcIdx(null); setDragOverIdx(null);
                        }}
                        onDragEnd={() => { setDragSrcIdx(null); setDragOverIdx(null); }}
                        style={{
                          opacity: dragSrcIdx === i ? 0.4 : 1,
                          outline: isOver ? "2px dashed rgba(69,137,255,0.6)" : "2px solid transparent",
                          outlineOffset: 2,
                          borderRadius: 10,
                          marginBottom: 8,
                          transition: "opacity 0.15s",
                          cursor: "grab",
                        }}
                      >
                        <HeatMetricRow
                          metric={metric}
                          index={i}
                          onChange={(idx, updated) => { const next = [...hm]; next[idx] = updated; updatePersonaHeatMetrics(activePersona, next); }}
                          onRemove={(idx) => { const next = hm.filter((_, j) => j !== idx); updatePersonaHeatMetrics(activePersona, next); }}
                        />
                      </div>
                    );
                  })}
                  {getPersonaHeatMetrics(activePersona).length === 0 && (
                    <div style={{ padding: 24, textAlign: "center", color: "rgba(255,255,255,0.35)", fontSize: 13 }}>
                      No heat metrics configured. Click "+ Add Metric" to add one, or "Reset to defaults" to restore the built-in metrics.
                    </div>
                  )}
                  <div style={{ marginTop: 16, padding: "12px 14px", background: "rgba(255,120,30,0.06)", borderRadius: 8, border: "1px solid rgba(255,120,30,0.15)" }}>
                    <div style={{ fontSize: 11, fontWeight: 600, color: "#FF8C42", marginBottom: 6 }}>How Metrics Work</div>
                    <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", lineHeight: 1.6 }}>
                      Metrics are queried as a timeseries. For the <strong style={{ color: "#FF8C42" }}>heat strip</strong>: each bucket gets a Z-score = (value − mean) ÷ std; the highest Z across all metrics becomes that bucket's heat. For the <strong style={{ color: "#4589FF" }}>assessment panel</strong>: the average bucket value is compared against the Warning/Critical thresholds you set on each metric row.<br />
                      The <strong style={{ color: "#4589FF" }}>blue indicator</strong> marks traffic metrics (neutral — higher is not worse, skipped in assessment). Use <strong>Nanoseconds → ms</strong> for Dynatrace latency metrics like <code style={{ color: "#FF8C42" }}>dt.service.request.response_time</code>.
                      {activePersona === "digital" && <><br />Digital defaults use <code style={{ color: "#FF8C42" }}>ext:app.web.*</code> RUM metrics — update keys if they differ in your environment.</>}
                    </div>
                  </div>
                </>
              </div>
            )}

            {activeTab === "personas" && (
              <div>
                <h3 style={{ margin: "0 0 6px", fontSize: 15, fontWeight: 700, color: "#fff" }}>Manage Personas</h3>
                <p style={{ margin: "0 0 12px", fontSize: 12, color: "rgba(255,255,255,0.45)" }}>Create, rename, export, or import personas. Changes are shared when saved; individual metric edits remain personal.</p>
                <input ref={importRef} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (file) void importPersona(file);
                }} />
                <button onClick={() => importRef.current?.click()} style={{ background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.4)", borderRadius: 6, color: "#7ab4ff", padding: "7px 12px", cursor: "pointer", marginBottom: 12 }}>Import Persona</button>
                {transferMessage && <div role="status" style={{ fontSize: 12, color: "#a9c9ff", marginBottom: 12 }}>{transferMessage}</div>}

                {allPersonas.map((p) => (
                  <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 12, background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 8, padding: "10px 14px", marginBottom: 8 }}>
                    <span style={{ fontSize: 22 }}>{p.icon}</span>
                    <div style={{ flex: 1 }}>
                      {renameId === p.id
                        ? <input aria-label={`Rename ${p.label}`} value={renameValue} onChange={(e) => setRenameValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") renamePersona(); if (e.key === "Escape") setRenameId(null); }} style={INPUT_STYLE} />
                        : <div style={{ fontSize: 13, fontWeight: 600, color: "#fff" }}>{p.label}{PERSONAS.some((builtIn) => builtIn.id === p.id) ? " (built-in)" : ""}</div>}
                      <div style={{ fontSize: 11, color: "rgba(255,255,255,0.45)" }}>{p.description}</div>
                    </div>
                    {renameId === p.id
                      ? <><button style={PERSONA_ACTION_STYLE} disabled={!renameValue.trim()} onClick={renamePersona}>Apply</button><button style={PERSONA_ACTION_STYLE} onClick={() => setRenameId(null)}>Cancel</button></>
                      : <button style={PERSONA_ACTION_STYLE} onClick={() => { setRenameId(p.id); setRenameValue(p.label); }}>Rename</button>}
                    <button style={PERSONA_ACTION_STYLE} onClick={() => exportPersona(p)}>Export</button>
                    <button
                      onClick={() => removePersona(p.id)}
                      style={{ background: "rgba(194,25,48,0.15)", border: "1px solid rgba(194,25,48,0.3)", color: "#ff6b7a", borderRadius: 6, padding: "5px 12px", fontSize: 12, cursor: "pointer" }}
                    >
                      Remove
                    </button>
                  </div>
                ))}

                {/* Create form */}
                <div style={{ marginTop: 20, padding: "16px 18px", background: "rgba(69,137,255,0.04)", border: "1px solid rgba(69,137,255,0.18)", borderRadius: 10 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: "#fff", marginBottom: 14 }}>Create New Persona</div>
                  <div style={{ display: "grid", gridTemplateColumns: "80px 1fr 1fr", gap: 12, marginBottom: 12 }}>
                    <div>
                      <label style={LABEL_STYLE}>Icon (emoji)</label>
                      <input
                        value={newPersonaIcon}
                        onChange={(e) => setNewPersonaIcon(e.target.value)}
                        placeholder="👤"
                        style={{ ...INPUT_STYLE, textAlign: "center", fontSize: 20 }}
                        maxLength={4}
                      />
                    </div>
                    <div>
                      <label style={LABEL_STYLE}>Name <span style={{ color: "#ff6b7a" }}>*</span></label>
                      <input
                        value={newPersonaName}
                        onChange={(e) => setNewPersonaName(e.target.value)}
                        placeholder="e.g. FinOps Engineer"
                        style={INPUT_STYLE}
                        onKeyDown={(e) => { if (e.key === "Enter") addCustomPersona(); }}
                      />
                    </div>
                    <div>
                      <label style={LABEL_STYLE}>Description</label>
                      <input
                        value={newPersonaDesc}
                        onChange={(e) => setNewPersonaDesc(e.target.value)}
                        placeholder="e.g. Cost & resource efficiency"
                        style={INPUT_STYLE}
                        onKeyDown={(e) => { if (e.key === "Enter") addCustomPersona(); }}
                      />
                    </div>
                  </div>
                  <button
                    onClick={addCustomPersona}
                    disabled={!newPersonaName.trim()}
                    style={{ background: newPersonaName.trim() ? "rgba(69,137,255,0.15)" : "rgba(255,255,255,0.04)", border: `1px solid ${newPersonaName.trim() ? "rgba(69,137,255,0.4)" : "rgba(255,255,255,0.1)"}`, borderRadius: 6, color: newPersonaName.trim() ? "#7ab4ff" : "rgba(255,255,255,0.3)", fontSize: 13, fontWeight: 600, padding: "7px 20px", cursor: newPersonaName.trim() ? "pointer" : "default" }}
                  >
                    + Create Persona
                  </button>
                  <div style={{ marginTop: 10, fontSize: 11, color: "rgba(255,255,255,0.3)", lineHeight: 1.6 }}>
                    After creating, switch to the <strong style={{ color: "rgba(255,255,255,0.5)" }}>Metrics</strong> tab to configure the new persona.
                  </div>
                </div>
              </div>
            )}

            {activeTab === "general" && (
              <div>
                <h3 style={{ margin: "0 0 20px", fontSize: 15, fontWeight: 700, color: "#fff" }}>General Settings</h3>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
                  <div>
                    <label style={{ ...LABEL_STYLE, fontSize: 12, marginBottom: 6 }}>Default Persona</label>
                    <CustomSelect<PersonaId>
                      value={draft.global?.defaultPersona ?? "developer"}
                      onChange={(val) => { setDraft((prev) => ({ ...prev, global: { ...prev.global, defaultPersona: val } })); markDirty(); }}
                      options={allPersonas.map((p) => ({ value: p.id, label: `${p.icon} ${p.label}` }))}
                    />
                    <div style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", marginTop: 6 }}>Shown pre-selected in the persona picker on new sessions.</div>
                  </div>
                  <div>
                    <label style={{ ...LABEL_STYLE, fontSize: 12, marginBottom: 6 }}>Auto-refresh Interval</label>
                    <CustomSelect<number>
                      value={draft.global?.refreshIntervalMs ?? 0}
                      onChange={(val) => { setDraft((prev) => ({ ...prev, global: { ...prev.global, refreshIntervalMs: val } })); markDirty(); }}
                      options={[
                        { value: 0, label: "Off" },
                        { value: 30000, label: "30 seconds" },
                        { value: 60000, label: "1 minute" },
                        { value: 300000, label: "5 minutes" },
                      ]}
                    />
                    <div style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", marginTop: 6 }}>How often to re-run all DQL queries.</div>
                  </div>
                </div>

                <div style={{ marginTop: 20 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "#e8eaf0", marginBottom: 8 }}>Overall health score ranges</div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
                    <label style={{ ...LABEL_STYLE, fontSize: 12 }}>
                      Yellow starts at
                      <select
                        aria-label="Yellow health score starts at"
                        style={{ ...INPUT_STYLE, marginTop: 6 }}
                        value={(draft.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS).yellowMin}
                        onChange={(e) => {
                          const yellowMin = Number(e.target.value);
                          setDraft((prev) => ({ ...prev, global: { ...prev.global, healthScoreThresholds: { ...(prev.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS), yellowMin } } }));
                          markDirty();
                        }}
                      >
                        {Array.from({ length: (draft.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS).greenMin - 1 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
                      </select>
                    </label>
                    <label style={{ ...LABEL_STYLE, fontSize: 12 }}>
                      Green starts at
                      <select
                        aria-label="Green health score starts at"
                        style={{ ...INPUT_STYLE, marginTop: 6 }}
                        value={(draft.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS).greenMin}
                        onChange={(e) => {
                          const greenMin = Number(e.target.value);
                          setDraft((prev) => ({ ...prev, global: { ...prev.global, healthScoreThresholds: { ...(prev.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS), greenMin } } }));
                          markDirty();
                        }}
                      >
                        {Array.from({ length: 100 - (draft.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS).yellowMin }, (_, i) => {
                          const value = (draft.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS).yellowMin + i + 1;
                          return <option key={value} value={value}>{value}</option>;
                        })}
                      </select>
                    </label>
                  </div>
                  <div style={{ fontSize: 11, color: "rgba(255,255,255,0.5)", marginTop: 6 }}>
                    Red: 0–{(draft.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS).yellowMin - 1}; yellow: {(draft.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS).yellowMin}–{(draft.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS).greenMin - 1}; green: {(draft.global?.healthScoreThresholds ?? DEFAULT_HEALTH_SCORE_THRESHOLDS).greenMin}–100. Applies to all personas; individual metric thresholds are unchanged.
                  </div>
                </div>

                <div style={{ marginTop: 20, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
                  <div>
                    <label style={{ ...LABEL_STYLE, fontSize: 12, marginBottom: 6 }}>Deep Dive risk threshold</label>
                    <CustomSelect<number>
                      value={draft.global?.deepDiveRiskZ ?? 1.5}
                      onChange={(val) => { setDraft((prev) => ({ ...prev, global: { ...prev.global, deepDiveRiskZ: val } })); markDirty(); }}
                      options={[{ value: 0.75, label: "0.75 standard deviations" }, { value: 1.5, label: "1.5 standard deviations (default)" }, { value: 2, label: "2 standard deviations" }, { value: 2.5, label: "2.5 standard deviations" }, { value: 3, label: "3 standard deviations" }]}
                    />
                    <div style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", marginTop: 6 }}>Measures deterioration against the analysis period baseline.</div>
                  </div>
                  <div>
                    <label style={{ ...LABEL_STYLE, fontSize: 12, marginBottom: 6 }}>Deep Dive leading-indicator window</label>
                    <CustomSelect<number>
                      value={draft.global?.deepDiveLookbackBuckets ?? 3}
                      onChange={(val) => { setDraft((prev) => ({ ...prev, global: { ...prev.global, deepDiveLookbackBuckets: val } })); markDirty(); }}
                      options={[1, 2, 3, 4, 6, 12].map(value => ({ value, label: `${value} previous bucket${value === 1 ? "" : "s"}${value === 3 ? " (default)" : ""}` }))}
                    />
                    <div style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", marginTop: 6 }}>Uses the selected timeframe's bucket size.</div>
                  </div>
                </div>

                <div style={{ marginTop: 20, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
                  <div>
                    <label style={{ ...LABEL_STYLE, fontSize: 12, marginBottom: 6 }}>Deep Dive analysis depth</label>
                    <CustomSelect<string>
                      value={draft.global?.deepDiveAnalysisDepth ?? "30d"}
                      onChange={(val) => { setDraft((prev) => ({ ...prev, global: { ...prev.global, deepDiveAnalysisDepth: val as "30d" | "14d" | "7d" } })); markDirty(); }}
                      options={[
                        { value: "30d", label: "30 days (slowest, most data)" },
                        { value: "14d", label: "14 days (balanced)" },
                        { value: "7d", label: "7 days (fastest, less data)" },
                      ]}
                    />
                    <div style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", marginTop: 6 }}>Shorter timeframes analyze faster but use fewer historical episodes.</div>
                  </div>
                </div>

                <div style={{ marginTop: 20, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 14px", background: "rgba(165,110,255,0.05)", borderRadius: 8, border: "1px solid rgba(165,110,255,0.15)" }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: "#e8eaf0" }}>✦ Dynatrace Intelligence</div>
                    <div style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", marginTop: 3 }}>Show the Dynatrace Intelligence button for Davis CoPilot AI analysis.</div>
                  </div>
                  <button
                    onClick={() => { setDraft((prev) => ({ ...prev, global: { ...prev.global, dtIntelligenceEnabled: !(prev.global?.dtIntelligenceEnabled ?? false) } })); markDirty(); }}
                    style={{ flexShrink: 0, width: 40, height: 22, borderRadius: 11, border: "none", cursor: "pointer", background: (draft.global?.dtIntelligenceEnabled ?? false) ? "rgba(165,110,255,0.7)" : "rgba(255,255,255,0.12)", transition: "background 0.2s", position: "relative" }}
                  >
                    <span style={{ position: "absolute", top: 3, left: (draft.global?.dtIntelligenceEnabled ?? false) ? 21 : 3, width: 16, height: 16, borderRadius: "50%", background: "#fff", transition: "left 0.2s", display: "block" }} />
                  </button>
                </div>

                <div style={{ marginTop: 20, padding: "16px 18px", background: "rgba(255,255,255,0.03)", borderRadius: 8, border: "1px solid rgba(255,255,255,0.08)" }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: "rgba(255,255,255,0.7)", marginBottom: 10 }}>About NavigatorIQ Launcher</div>
                  <div style={{ fontSize: 12, color: "rgba(255,255,255,0.45)", lineHeight: 1.7 }}>
                    NavigatorIQ Launcher is an unofficial community app for Dynatrace. It is not supported by Dynatrace.<br />
                    App version: <strong style={{ color: "rgba(255,255,255,0.7)" }}>{APP_VERSION}</strong><br />
                    <a href="https://github.com/TechShady/NavigatorIQ" target="_blank" rel="noopener noreferrer" style={{ color: "#4589FF" }}>GitHub Repository</a>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </PopupWindow>
    </div>
  );
}
