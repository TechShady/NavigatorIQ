import React, { useState } from "react";
import { createPortal } from "react-dom";
import { getEnvironmentUrl } from "@dynatrace-sdk/app-environment";
import { PopupCloseButton, PopupWindow } from "./PopupWindow";
import { buildFtrSkill } from "../ftrSkill";
import type { FtrSkillContext } from "../ftrSkill";

export function FtrSkillPanel({ context, onClose }: { context: FtrSkillContext; onClose: () => void }) {
  const { name, content } = buildFtrSkill(context);
  const [message, setMessage] = useState("");
  const download = () => {
    const url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "SKILL.md";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setMessage("Skill copied.");
    } catch (error) {
      setMessage(`Copy failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 100020, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.65)" }}>
      <PopupWindow style={{ background: "#1A1D23", color: "#e8eeff", border: "1px solid #536078", borderRadius: 12, width: 800, maxWidth: "94vw", maxHeight: "85vh", display: "flex", flexDirection: "column", padding: 18 }}>
        <div data-popup-drag-handle style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <strong>Skills — {context.metric}</strong><PopupCloseButton onClick={onClose}>×</PopupCloseButton>
        </div>
        <p>Download or copy this reusable Agent Skill for Copilot or Claude. It contains the selected row and timeframe; review it before sharing.</p>
        <p>Save the downloaded file as <code>SKILL.md</code> inside a folder named <code>{name}</code> under <code>.github/skills</code> (Copilot) or <code>.claude/skills</code> (Claude Code). Ask your agent to run the skill; dtctl and Dynatrace access are required.</p>
        <pre aria-label="Skill preview" style={{ whiteSpace: "pre-wrap", overflow: "auto", background: "#101522", padding: 12, borderRadius: 6, fontSize: 12 }}>{content}</pre>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <button onClick={download}>Download SKILL.md</button>
          <a href={`${getEnvironmentUrl()}/ui/apps/dynatrace.agent.studio/skills`} target="_blank" rel="noopener noreferrer" style={{ background: "#333b4b", border: "1px solid #536078", borderRadius: 4, padding: "3px 8px", color: "#e8eeff", textDecoration: "none", fontSize: 13 }}>Knowledgebase App</a>
          <button onClick={() => void copy()}>Copy skill</button><span role="status">{message}</span>
        </div>
        <p>Open Knowledgebase App to upload the downloaded skill; uploading is not automatic and requires access to the app.</p>
      </PopupWindow>
    </div>, document.body);
}
