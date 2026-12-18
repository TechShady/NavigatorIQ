import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { PopupCloseButton, PopupWindow } from "./PopupWindow";

export function EasterEgg() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "e") {
        event.preventDefault();
        setOpen(true);
      } else if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (!open) return null;
  return createPortal(
    <div
      style={{ position: "fixed", inset: 0, zIndex: 110000, display: "flex", alignItems: "center", justifyContent: "center", padding: 18, background: "rgba(0,0,0,0.82)" }}
      onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}
    >
      <PopupWindow
        role="dialog"
        aria-modal="true"
        aria-label="Easter egg"
        style={{ position: "relative", background: "#111827", border: "1px solid rgba(255,255,255,0.2)", borderRadius: 12, padding: 12, width: "min(960px, 94vw)", maxHeight: "92vh", overflow: "hidden", boxShadow: "0 16px 64px rgba(0,0,0,0.7)" }}
      >
        <div data-popup-drag-handle style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <strong>Easter egg</strong>
          <PopupCloseButton onClick={() => setOpen(false)} aria-label="Close easter egg" title="Close">✕</PopupCloseButton>
        </div>
        <img
          src="assets/Eddie.png"
          alt="Eddie with a Dynatrace flag"
          style={{ display: "block", maxWidth: "100%", maxHeight: "calc(92vh - 60px)", width: "auto", height: "auto", margin: "0 auto", objectFit: "contain" }}
        />
      </PopupWindow>
    </div>,
    document.body,
  );
}
