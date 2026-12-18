import React, { createContext, forwardRef, useContext, useEffect, useImperativeHandle, useRef, useState } from "react";
import { MaximizeIcon, MinimizeIcon } from "@dynatrace/strato-icons";
import "./PopupWindow.css";

const PopupContext = createContext({ maximized: false, toggle: () => {} });

type PopupWindowProps = React.HTMLAttributes<HTMLDivElement> & { movable?: boolean };

export const PopupWindow = forwardRef<HTMLDivElement, PopupWindowProps>(
  function PopupWindow({ className = "", children, movable = true, ...props }, ref) {
    const [maximized, setMaximized] = useState(false);
    const [dragPosition, setDragPosition] = useState<{ left: number; top: number } | null>(null);
    const dragRef = useRef<{ startX: number; startY: number; left: number; top: number } | null>(null);
    const popupRef = useRef<HTMLDivElement | null>(null);
    useImperativeHandle(ref, () => {
      if (!popupRef.current) throw new Error("Popup window element is unavailable.");
      return popupRef.current;
    }, []);
    useEffect(() => {
      const onMove = (event: MouseEvent) => {
        const drag = dragRef.current;
        const popup = popupRef.current;
        if (!drag || !popup) return;
        const { width, height } = popup.getBoundingClientRect();
        const minLeft = Math.min(0, 80 - width);
        const maxLeft = Math.max(0, window.innerWidth - 80);
        const maxTop = Math.max(0, window.innerHeight - Math.min(56, height));
        setDragPosition({
          left: Math.max(minLeft, Math.min(maxLeft, drag.left + event.clientX - drag.startX)),
          top: Math.max(0, Math.min(maxTop, drag.top + event.clientY - drag.startY)),
        });
      };
      const onUp = () => { dragRef.current = null; };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      return () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
    }, []);

    const onMouseDownCapture = (event: React.MouseEvent<HTMLDivElement>) => {
      const popup = popupRef.current;
      const target = event.target as HTMLElement;
      const explicitHandle = target.closest("[data-popup-drag-handle], [style*='cursor: move'], [style*='cursor: grab']");
      const header = popup?.firstElementChild;
      const hasTitle = header?.querySelector("h1, h2, h3, [role='heading'], .cio-ai-title, [data-popup-title]");
      const isHeader = Boolean(explicitHandle && popup?.contains(explicitHandle))
        || Boolean(header && hasTitle && header.contains(target));
      const isInteractive = target.closest("button, a, input, select, textarea, [role='button'], [contenteditable='true']");
      if (!maximized && movable && popup && isHeader && !isInteractive && event.button === 0) {
        const bounds = popup.getBoundingClientRect();
        dragRef.current = { startX: event.clientX, startY: event.clientY, left: bounds.left, top: bounds.top };
        event.preventDefault();
      }
      if (maximized && target.closest('[style*="cursor: move"], [style*="cursor: grab"], [style*="-resize"]')) event.stopPropagation();
      props.onMouseDownCapture?.(event);
    };

    return (
      <PopupContext.Provider value={{ maximized, toggle: () => setMaximized(value => !value) }}>
        <div {...props} ref={popupRef} role={props.role ?? "dialog"} data-popup-window=""
          style={{ ...props.style, ...(dragPosition ? { position: "fixed", left: dragPosition.left, top: dragPosition.top, margin: 0, transform: "none" } : {}), ...(maximized ? { zIndex: props.style?.zIndex ?? 10000 } : {}) }}
          onMouseDownCapture={onMouseDownCapture}
          className={`${className} iq-popup-window${maximized ? " iq-popup-maximized" : ""}`}>
          {children}
        </div>
      </PopupContext.Provider>
    );
  }
);

export function PopupToggle() {
  const { maximized, toggle } = useContext(PopupContext);
  const label = maximized ? "Restore window" : "Maximize window";
  return (
    <button type="button" className="iq-popup-toggle" title={label} aria-label={label} aria-pressed={maximized}
      onMouseDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); toggle(); }}>
      {maximized ? <MinimizeIcon /> : <MaximizeIcon />}
    </button>
  );
}

export function PopupCloseButton(props: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <span className="iq-popup-controls" style={{ marginLeft: props.style?.marginLeft }}>
      <PopupToggle />
      <button type="button" aria-label="Close window" {...props} style={{ ...props.style, marginLeft: 0 }} />
    </span>
  );
}

export function PopupStatusWindow({ children, onClose, style }: {
  children: React.ReactNode;
  onClose: () => void;
  style?: React.CSSProperties;
}) {
  return (
    <PopupWindow style={{ background: "#1A1D23", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 10, padding: "24px 32px", ...style }}
      onClick={event => event.stopPropagation()}>
      <div data-popup-drag-handle style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
        <PopupCloseButton onClick={onClose} style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", fontSize: 20 }}>&#x2715;</PopupCloseButton>
      </div>
      {children}
    </PopupWindow>
  );
}