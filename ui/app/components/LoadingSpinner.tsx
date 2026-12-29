import React from "react";

const KEYFRAMES = `
  @keyframes iq-radar { to { transform: rotate(360deg); } }
  @keyframes iq-blip  { 0%, 100% { opacity: 0.05; } 50% { opacity: 0.9; } }
`;

export function LoadingSpinner({
  message,
  size = "md",
  padding = 32,
  style,
}: {
  message?: React.ReactNode;
  size?: "sm" | "md" | "lg";
  padding?: number;
  style?: React.CSSProperties;
}) {
  const dim = size === "sm" ? 48 : size === "lg" ? 96 : 72;
  return (
    <div role="status" style={{ textAlign: "center", padding, ...style }}>
      <svg width={dim} height={dim} viewBox="0 0 96 96" style={{ display: "block", margin: "0 auto 14px" }}>
        <circle cx={48} cy={48} r={44} fill="rgba(69,137,255,0.03)" stroke="rgba(69,137,255,0.2)" strokeWidth={0.75} strokeDasharray="4,3" />
        <circle cx={48} cy={48} r={30} fill="none" stroke="rgba(69,137,255,0.14)" strokeWidth={0.75} strokeDasharray="3,2" />
        <circle cx={48} cy={48} r={15} fill="none" stroke="rgba(69,137,255,0.1)" strokeWidth={0.75} />
        <line x1={4} y1={48} x2={92} y2={48} stroke="rgba(69,137,255,0.08)" strokeWidth={0.75} />
        <line x1={48} y1={4} x2={48} y2={92} stroke="rgba(69,137,255,0.08)" strokeWidth={0.75} />
        <g style={{ transformOrigin: "48px 48px", animation: "iq-radar 2.4s linear infinite" }}>
          <path d="M48,48 L48,4 A44,44 0 0,0 10,70 Z" fill="rgba(69,137,255,0.045)" />
          <path d="M48,48 L48,4 A44,44 0 0,0 4,48 Z" fill="rgba(69,137,255,0.09)" />
          <line x1={48} y1={48} x2={48} y2={4} stroke="#4589FF" strokeWidth={2} opacity={0.9} />
          <circle cx={48} cy={4} r={3.5} fill="#FF3D9A" />
        </g>
        <circle cx={65} cy={20} r={3} fill="#FF3D9A" style={{ animation: "iq-blip 1.6s ease-in-out 0.2s infinite" }} />
        <circle cx={30} cy={60} r={2.5} fill="#4589FF" style={{ animation: "iq-blip 2s ease-in-out 0.75s infinite" }} />
        <circle cx={74} cy={56} r={3} fill="#FFF04D" style={{ animation: "iq-blip 1.8s ease-in-out 1.3s infinite" }} />
        <circle cx={24} cy={30} r={2} fill="#4589FF" style={{ animation: "iq-blip 2.3s ease-in-out 0.5s infinite" }} />
        <circle cx={58} cy={76} r={2} fill="#FF3D9A" style={{ animation: "iq-blip 1.9s ease-in-out 1.0s infinite" }} />
        <circle cx={48} cy={48} r={3} fill="#4589FF" opacity={0.65} />
        <style>{KEYFRAMES}</style>
      </svg>
      {message && (
        <div style={{ fontSize: 13, color: "rgba(255,255,255,0.5)", lineHeight: 1.5 }}>{message}</div>
      )}
    </div>
  );
}
