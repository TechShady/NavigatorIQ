import React from "react";
import type { PersonaHealthStatus } from "./PersonaHealthProbe";

export function PersonaHealthIndicator({ status, style }: { status?: PersonaHealthStatus; style?: React.CSSProperties }) {
  const loading = !status || status.state === "loading";
  const label = loading ? "Status loading" : status.state === "error" ? `Status unavailable: ${status.message}` : `Health: ${status.health}`;
  if (loading) {
    return <span role="img" aria-label={label} title={label} className="iq-persona-spinner" style={style} />;
  }
  if (status.state === "error") {
    return <span role="img" aria-label={label} title={label} style={{ width: 12, height: 12, borderRadius: "50%", background: "#777", color: "#fff", fontSize: 10, fontWeight: 700, lineHeight: "12px", textAlign: "center", flexShrink: 0, ...style }}>!</span>;
  }
  const color = status.health === "red" ? "#EF4444" : status.health === "yellow" ? "#F59E0B" : "#10B981";
  return <span role="img" aria-label={label} title={label} style={{ width: 7, height: 7, borderRadius: "50%", background: color, boxShadow: `0 0 5px ${color}`, flexShrink: 0, ...style }} />;
}
