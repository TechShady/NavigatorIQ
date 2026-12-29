import React, { useState } from "react";
import { useWatchpoints } from "./WatchpointContext";
import { LoadingSpinner } from "./LoadingSpinner";

const button: React.CSSProperties = { background: "rgba(69,137,255,0.15)", border: "1px solid rgba(69,137,255,0.4)", borderRadius: 6, color: "#a9ceff", padding: "5px 10px", cursor: "pointer", fontSize: 13 };
const pct = (value: number | null) => value === null ? "unavailable" : `${(value * 100).toFixed(1)}%`;

export function WatchpointsOverview({ appName = "", headless = false }: { appName?: string; headless?: boolean }) {
  const context = useWatchpoints();
  if (!context) return null;
  const items = context.items.filter(item => item.persona === context.persona);
  if (!context.loading && !context.error && !items.length) return null;
  return <section style={headless ? { color: "#e8eeff" } : { padding: 16, marginBottom: 16, border: "1px solid rgba(69,137,255,0.35)", borderRadius: 8, color: "#e8eeff" }}>
    {!headless && <><strong>Saved watchpoints</strong><div style={{ fontSize: 12, marginTop: 4 }}>Evaluated on app open or refresh using new data only, up to the latest 30 days. No alerts are created.</div></>}
    {context.loading && <LoadingSpinner message="Loading watchpoints…" size="sm" padding={8} />}
    {context.error && <div role="alert">{context.error}</div>}
    {items.map(item => {
      const evaluation = context.evaluations[item.id];
      return <div key={item.id} style={{ marginTop: 10, padding: 10, background: "rgba(255,255,255,0.04)", borderRadius: 6 }}>
        <strong>{item.indicator.label} → {item.primary.label}</strong> · {item.target?.label ?? "Persona-wide"}
        {appName && <div style={{ fontSize: 12 }}>Saved application filters: primary {item.primary.appScope || "none (may be environment-wide)"} · indicator {item.indicator.appScope || "none (may be environment-wide)"}</div>}
        <div style={{ fontSize: 12 }}>Primary scope: {item.primaryScope} · Indicator scope: {item.indicatorScope}</div>
        <div style={{ fontSize: 12 }}>Historical holdout: {pct(item.historicalPrecision)} precision, {pct(item.historicalRecall)} recall, {item.historicalLift.toFixed(2)}× lift.</div>
        {!evaluation || evaluation.status === "loading" ? <LoadingSpinner message="Evaluating new data…" size="sm" padding={6} />
          : evaluation.status === "error" ? <div role="alert">Evaluation unavailable: {evaluation.message}</div>
            : <div>
              <strong>{evaluation.result.status === "holding" ? "Holding" : evaluation.result.status === "weakening" ? "Weakening" : "Insufficient new data"}</strong>
              {" "}· {evaluation.result.total}/{evaluation.result.possibleWindows} eligible non-overlapping windows
              {" "}· {evaluation.result.hits}/{evaluation.result.alarms} indicator windows followed by a spike ({pct(evaluation.result.precision)} precision)
              {" "}· {evaluation.result.hits}/{evaluation.result.spikes} spike windows had an indicator ({pct(evaluation.result.recall)} recall)
              {" "}· lift {evaluation.result.lift === null ? "unavailable" : `${evaluation.result.lift.toFixed(2)}×`}.
              {evaluation.result.endMs > evaluation.result.startMs && <div style={{ fontSize: 12 }}>New-data window: {new Date(evaluation.result.startMs).toLocaleString()} – {new Date(evaluation.result.endMs).toLocaleString()}.</div>}
            </div>}
      </div>;
    })}
    {items.length > 0 && <div style={{ fontSize: 12, marginTop: 8 }}>Windows with missing data or an already-elevated primary metric are not eligible. A status requires at least 60 eligible windows, 10 indicator windows, 10 spike windows and 5 matches. “Holding” means lift above 1 and precision at least 80% of the historical holdout; otherwise sufficient evidence is “weakening.” These are descriptive, not guarantees. Manage watchpoints in Settings.</div>}
  </section>;
}

export function ManageWatchpoints() {
  const context = useWatchpoints();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  if (!context) return <div role="alert">Watchpoint storage is unavailable.</div>;
  const selectedIds = selected.filter(id => context.items.some(item => item.id === id));
  const remove = async () => {
    if (!selectedIds.length) return;
    setBusy(true);
    setMessage("");
    try {
      await context.remove(selectedIds);
      setSelected([]);
      setFailed(false);
      setMessage(`Deleted ${selectedIds.length} watchpoint${selectedIds.length === 1 ? "" : "s"}.`);
    } catch (reason) {
      setFailed(true);
      setMessage(`Watchpoints were not deleted: ${reason instanceof Error ? reason.message : String(reason)}`);
    } finally {
      setBusy(false);
    }
  };
  return <div style={{ color: "#e8eeff" }}>
    <h3>Saved watchpoints</h3>
    <p>These are personal and include all personas. Select the watchpoints to delete; unselected watchpoints are kept. Deletion is saved immediately and does not create or remove alerts.</p>
    {context.loading && <LoadingSpinner message="Loading watchpoints…" size="sm" padding={8} />}
    {context.error && <div role="alert">{context.error}</div>}
    {!context.loading && !context.error && !context.items.length && <div>No saved watchpoints.</div>}
    {context.items.map(item => <label key={item.id} style={{ display: "flex", gap: 10, padding: 10, marginBottom: 6, background: "rgba(255,255,255,0.04)", borderRadius: 6 }}>
      <input type="checkbox" checked={selected.includes(item.id)} disabled={busy} onChange={event => setSelected(current => event.target.checked ? [...current, item.id] : current.filter(id => id !== item.id))} />
      <span><strong>{item.indicator.label} → {item.primary.label}</strong><br />
        Persona: {item.persona} · {item.target?.label ?? "Persona-wide"} · saved {new Date(item.savedAtMs).toLocaleString()}<br />
        Primary: {item.primaryScope} · Indicator: {item.indicatorScope}
      </span>
    </label>)}
    {context.items.length > 0 && <button type="button" style={button} disabled={busy || !selectedIds.length || Boolean(context.error)} onClick={() => { void remove(); }}>Delete selected ({selectedIds.length})</button>}
    {message && <div role={failed ? "alert" : "status"}>{message}</div>}
  </div>;
}
