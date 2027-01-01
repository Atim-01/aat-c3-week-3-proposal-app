"use client";

import { useEffect, useId, useRef } from "react";
import type { UploadIssue } from "@/lib/files/upload-issues";

export type UploadRejection = UploadIssue & { fileName: string };

export function UploadErrorModal(props: {
  open: boolean;
  rejections: UploadRejection[];
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const onClose = props.onClose;
  const single = props.rejections.length === 1 ? props.rejections[0] : null;

  useEffect(() => {
    if (!props.open) return;
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = dialogRef.current;
    node?.querySelector<HTMLElement>("button:not([disabled])")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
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
  }, [onClose, props.open]);

  if (!props.open || !props.rejections.length) return null;

  return (
    <div className="generation-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="generation-modal upload-error-modal" role="alertdialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{single ? single.title : "Some files could not be uploaded"}</h2>
        {single ? <>
          <p className="upload-error-file">{single.fileName}</p>
          <p>{single.message}</p>
          <p className="form-hint">{single.recovery}</p>
        </> : <ul className="upload-error-list">
          {props.rejections.map((rejection) => (
            <li key={`${rejection.fileName}-${rejection.kind}`}>
              <strong>{rejection.fileName}</strong>
              <span>{rejection.title}. {rejection.message} {rejection.recovery}</span>
            </li>
          ))}
        </ul>}
        <div className="generation-modal-actions">
          <button type="button" className="primary-button" onClick={onClose}>{single?.kind === "limit" ? "Review attachments" : "Choose another file"}</button>
        </div>
      </div>
    </div>
  );
}
