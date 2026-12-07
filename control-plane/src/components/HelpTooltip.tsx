"use client";

import { useEffect, useId, useRef, useState } from "react";
import { HelpCircle } from "lucide-react";
import { FIELD_HELP_TOOLTIPS } from "@/lib/policy-guides";

interface HelpTooltipProps {
  fieldKey: string;
  guidedMode?: boolean;
  align?: "left" | "right";
}

export default function HelpTooltip({
  fieldKey,
  guidedMode = true,
  align = "left",
}: HelpTooltipProps) {
  const tip = FIELD_HELP_TOOLTIPS[fieldKey];
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!open) return;
    function handleOutside(event: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleEsc(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, [open]);

  if (!tip) return null;

  return (
    <span ref={wrapRef} className="gw-help-tooltip-wrap">
      <button
        type="button"
        className={`gw-help-trigger ${guidedMode ? "guided" : ""}`}
        aria-label={`Help: ${tip.title}`}
        aria-expanded={open}
        aria-controls={popoverId}
        title={tip.summary}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <HelpCircle size={13} strokeWidth={2} aria-hidden="true" />
      </button>
      {open && (
        <span
          id={popoverId}
          role="tooltip"
          className={`gw-help-popover ${align === "right" ? "align-right" : ""}`}
          onClick={(e) => e.stopPropagation()}
        >
          <strong className="gw-help-popover-title">{tip.title}</strong>
          <span className="gw-help-popover-body">{tip.summary}</span>
          {tip.pitfall && (
            <span className="gw-help-popover-pitfall">
              <strong>Watch out:</strong> {tip.pitfall}
            </span>
          )}
          {tip.example && (
            <code className="gw-help-popover-example">{tip.example}</code>
          )}
        </span>
      )}
    </span>
  );
}
