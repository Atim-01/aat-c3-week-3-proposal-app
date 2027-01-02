"use client";
import { useLayoutEffect, useRef } from "react";

export function PromptComposer(props: { value: string; disabled: boolean; busy: boolean; onChange: (value: string) => void; onSend: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const canSend = !props.disabled && !props.busy && Boolean(props.value.trim());
  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  }, [props.value]);
  return <form className="composer" onSubmit={(event) => { event.preventDefault(); if (canSend) props.onSend(); }}>
    <textarea ref={field} rows={1} maxLength={2000} aria-label="Ask AI to change this section" placeholder="Ask AI to change this section" value={props.value} disabled={props.disabled || props.busy}
      onChange={(event) => props.onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (canSend) props.onSend();
      }} />
    <button type="submit" aria-label="Send" title="Send" disabled={!canSend}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg>
    </button>
  </form>;
}
