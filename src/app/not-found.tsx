import Link from "next/link";
import { AuthFrame } from "@/app/auth-frame";
import { AuthStatusIcon } from "@/components/auth-status-icon";

export default function NotFoundPage() {
  return <AuthFrame><section className="auth-card auth-result-card" aria-labelledby="not-found-title"><AuthStatusIcon kind="warning" /><h1 id="not-found-title">Page unavailable</h1><p>This page may have moved or may no longer be available.</p><div className="auth-result-actions"><Link className="primary-button auth-submit" href="/workspaces">Return to workspaces</Link><form action="/api/auth/logout" method="post"><button type="submit" className="auth-action-link">Sign out</button></form></div></section></AuthFrame>;
}
