import Link from "next/link";
import { AuthFrame } from "@/app/auth-frame";
import { AuthStatusIcon } from "@/components/auth-status-icon";

export default function WorkspaceUnavailablePage() {
  return <AuthFrame><section className="auth-card auth-result-card" aria-labelledby="workspace-unavailable-title"><AuthStatusIcon kind="warning" /><h1 id="workspace-unavailable-title">Workspace access unavailable</h1><p>You currently don&apos;t have access to this workspace. If you believe this is a mistake, please contact your workspace administrator.</p><div className="auth-result-actions"><Link className="primary-button auth-submit" href="/workspaces">Return to workspaces</Link><form action="/api/auth/logout" method="post"><button type="submit" className="auth-action-link">Sign out</button></form></div></section></AuthFrame>;
}
