"use client";

import { CheckCircle2, Circle, Rocket, X } from "lucide-react";
import type { OnboardingChecklistSummary, OnboardingStepStatus } from "@/lib/onboarding-and-recipes";

interface OnboardingChecklistProps {
  summary: OnboardingChecklistSummary;
  busy?: boolean;
  onAction: (stepId: OnboardingStepStatus["id"]) => void;
  onDismiss: () => void;
}

export default function OnboardingChecklist({
  summary,
  busy = false,
  onAction,
  onDismiss,
}: OnboardingChecklistProps) {
  return (
    <section className="gw-onboarding-card" aria-label="First-Run Onboarding Checklist">
      <div className="gw-onboarding-header">
        <div className="gw-onboarding-title-wrap">
          <Rocket size={16} strokeWidth={2} className="gw-onboarding-icon" aria-hidden="true" />
          <div>
            <strong>Getting Started Checklist</strong>
            <span className="gw-onboarding-progress">
              {summary.completedCount}/{summary.totalCount} completed
            </span>
          </div>
        </div>
        <button
          type="button"
          className="gw-btn sm"
          onClick={onDismiss}
          aria-label="Dismiss Onboarding Checklist"
        >
          <X size={13} aria-hidden="true" />
          <span>Dismiss</span>
        </button>
      </div>

      <div className="gw-onboarding-grid">
        {summary.steps.map((step) => (
          <div
            key={step.id}
            className={`gw-onboarding-step ${step.completed ? "done" : ""}`}
          >
            <div className="gw-onboarding-step-top">
              {step.completed ? (
                <CheckCircle2 size={16} className="gw-onboarding-check done" aria-hidden="true" />
              ) : (
                <Circle size={16} className="gw-onboarding-check" aria-hidden="true" />
              )}
              <span className="gw-onboarding-step-title">{step.title}</span>
            </div>
            <p className="gw-onboarding-step-desc">{step.description}</p>
            <button
              type="button"
              className={`gw-btn sm ${step.completed ? "" : "primary"}`}
              disabled={busy}
              onClick={() => onAction(step.id)}
            >
              {step.completed ? "Review" : step.actionLabel}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
