"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AppDialog } from "./app-dialog";

export type ConfirmOptions = {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
};

/**
 * In-app yes-or-no question. Resolves true only when the action button is pressed;
 * Cancel, Escape, the close button, the backdrop and unmounting all resolve false.
 * The page keeps running while it is open, so callers must read live state after awaiting.
 */
export function useConfirm() {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((confirmed: boolean) => void) | null>(null);
  const descriptionId = useId();

  const settle = useCallback((confirmed: boolean) => {
    const resolve = resolver.current;
    resolver.current = null;
    setOptions(null);
    resolve?.(confirmed);
  }, []);
  const confirm = useCallback((next: ConfirmOptions) => new Promise<boolean>((resolve) => {
    resolver.current?.(false);
    resolver.current = resolve;
    setOptions(next);
  }), []);
  useEffect(() => () => { resolver.current?.(false); resolver.current = null; }, []);

  const confirmDialog = options ? createPortal(
    <AppDialog title={options.title} open onClose={() => settle(false)} danger={options.danger} describedBy={descriptionId}>
      <p id={descriptionId} className="confirm-description">{options.description}</p>
      <div className="dialog-actions confirm-actions">
        <button type="button" className="quiet-button" data-autofocus onClick={() => settle(false)}>{options.cancelLabel ?? "Cancel"}</button>
        <button type="button" className={options.danger ? "danger-button" : "primary-button"} onClick={() => settle(true)}>{options.confirmLabel}</button>
      </div>
    </AppDialog>,
    document.body,
  ) : null;

  return { confirm, confirmDialog, confirming: options !== null };
}
