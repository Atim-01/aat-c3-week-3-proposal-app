"use client";

import { useEffect } from "react";
import { AuthFrame } from "@/app/auth-frame";
import { AuthStatusIcon } from "@/components/auth-status-icon";

export default function ApplicationError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error("Application route failed", { digest: error.digest }); }, [error]);
  return <AuthFrame><section className="auth-card auth-result-card" aria-labelledby="application-error-title"><AuthStatusIcon kind="warning" /><h1 id="application-error-title">Something went wrong</h1><p>This part of the application is temporarily unavailable. Try again in a moment.</p><div className="auth-result-actions"><button type="button" className="primary-button auth-submit" onClick={reset}>Try again</button><form action="/api/auth/logout" method="post"><button type="submit" className="auth-action-link">Sign out</button></form></div></section></AuthFrame>;
}
