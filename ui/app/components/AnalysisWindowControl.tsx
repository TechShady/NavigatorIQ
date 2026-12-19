import React, { useState } from "react";
import { resolveDqlTimeframeEnd } from "../queries";

export function analysisWindow(to: string, days: number): { from: string; to: string } {
  const end = resolveDqlTimeframeEnd(to);
  return {
    from: JSON.stringify(new Date(end - days * 86400000).toISOString()),
    to: JSON.stringify(new Date(end).toISOString()),
  };
}

export function AnalysisWindowControl({ days, onChange }: { days: number; onChange: (days: number) => void }) {
  const [pending, setPending] = useState(String(days));
  const value = Number(pending);
  const valid = Number.isInteger(value) && value >= 1 && value <= 365;
  return <label onMouseDown={event => event.stopPropagation()} style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11 }}>
    Analysis days
    <input aria-label="Analysis days" type="number" min={1} max={365} value={pending} onChange={event => setPending(event.target.value)} style={{ width: 52 }} />
    <button type="button" disabled={!valid || value === days} onClick={() => onChange(value)}>Apply</button>
  </label>;
}
