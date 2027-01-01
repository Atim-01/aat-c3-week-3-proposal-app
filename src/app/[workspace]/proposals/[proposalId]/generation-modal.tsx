"use client";

import { useEffect, useId, useRef } from "react";
import { GENERATION_STAGES, generationStageLabel } from "@/lib/proposals/generation-progress";

export function GenerationModal(props: {
  open: boolean;
  phase: "loading" | "success" | "failure";
  stageIndex: number;
  error: string;
  canRetry: boolean;
  unknownOutcome: boolean;
  onRetry: () => void;
  onCheckStatus: () => void;
  onViewEditor: () => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const loading = props.phase === "loading";
  const onClose = props.onClose;

  useEffect(() => {
    if (!props.open) return;
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = dialogRef.current;
    const initial = node?.querySelector<HTMLElement>("button:not([disabled])");
    initial?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (!loading) onClose();
        return;
      }
      if (event.key !== "Tab" || !node) return;
      const items = [...node.querySelectorAll<HTMLElement>("button:not([disabled])")].filter((item) => item.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = originalOverflow;
      previousFocus.current?.focus();
    };
  }, [loading, onClose, props.open, props.phase]);

  if (!props.open) return null;
  const currentStage = generationStageLabel(props.stageIndex);

  return (
    <div className="generation-modal-backdrop">
      <div ref={dialogRef} className="generation-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        {props.phase === "success" ? <>
          <div className="generation-success-mark" aria-hidden="true">✓</div>
          <h2 id={titleId}>Your proposal is ready!</h2>
          <button type="button" className="primary-button" onClick={props.onViewEditor}>View proposal in editor</button>
        </> : props.phase === "failure" ? <>
          <h2 id={titleId}>Generation could not be completed</h2>
          <p className="status-banner is-error" role="alert">{props.error}</p>
          <div className="generation-modal-actions">
            {props.unknownOutcome
              ? <button type="button" className="primary-button" onClick={props.onCheckStatus}>Check generation status</button>
              : props.canRetry
                ? <button type="button" className="primary-button" onClick={props.onRetry}>Try again</button>
                : null}
            <button type="button" className="quiet-button" onClick={props.onClose}>Close</button>
          </div>
        </> : <>
          <div className="generation-spinner generation-spinner-lg" aria-hidden="true" />
          <h2 id={titleId}>Generating your proposal</h2>
          <ol className="generation-stage-list" aria-live="polite">
            {GENERATION_STAGES.map((stage, index) => {
              const state = index < props.stageIndex ? "is-complete" : index === props.stageIndex ? "is-current" : "";
              return <li key={stage} className={state}>{stage}</li>;
            })}
          </ol>
          <p className="sr-only" role="status">{currentStage}</p>
        </>}
      </div>
    </div>
  );
}
