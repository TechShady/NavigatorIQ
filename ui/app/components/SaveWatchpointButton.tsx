import React, { useState } from "react";
import type { HeatMetricConfig } from "../types";
import type { DeepDiveSeries } from "../deepDiveAnalysis";
import type { DeepDiveTarget } from "../deepDiveContext";
import type { Watchpoint } from "../deepDiveEvidence";
import { createSavedWatchpoint } from "../watchpoints";
import { useWatchpoints } from "./WatchpointContext";

export function SaveWatchpointButton({ metrics, series, primaryIndex, watchpoint, target, threshold, lookback, bucketMs, validationEndMs }: {
  metrics: HeatMetricConfig[]; series: DeepDiveSeries[]; primaryIndex: number; watchpoint: Watchpoint;
  target?: DeepDiveTarget; threshold: number; lookback: number; bucketMs: number; validationEndMs: number;
}) {
  const context = useWatchpoints();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  if (!context) return null;
  if (metrics.some(metric => metric.appScope)) return <div style={{ marginTop: 8 }}>Saving application-filtered watchpoints is not supported.</div>;
  const handleSave = async () => {
    setSaving(true);
    setMessage("");
    try {
      const item = createSavedWatchpoint(context.persona, metrics, series, primaryIndex, watchpoint, target, threshold, lookback, bucketMs, validationEndMs, Date.now());
      await context.save(item);
      setFailed(false);
      setMessage("Saved. New data will be evaluated when the app is opened or refreshed; no alert was created.");
    } catch (reason) {
      setFailed(true);
      setMessage(`Watchpoint not saved: ${reason instanceof Error ? reason.message : String(reason)}`);
    } finally {
      setSaving(false);
    }
  };
  return <div style={{ marginTop: 8 }}>
    <button type="button" onClick={() => { void handleSave(); }} disabled={saving || context.loading || Boolean(context.error)} style={{ fontSize: "inherit", padding: "5px 10px", cursor: "pointer" }}>
      {saving ? "Saving…" : "Save watchpoint"}
    </button>
    {context.error && <div role="alert">{context.error}</div>}
    {message && <div role={failed ? "alert" : "status"}>{message}</div>}
  </div>;
}
