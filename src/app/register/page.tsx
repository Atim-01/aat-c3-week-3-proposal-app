import Link from "next/link";
import { AuthForm } from "@/app/auth-form";
import { AuthFrame } from "@/app/auth-frame";
import { createClient } from "@/lib/supabase/server";
import { roleLabel } from "@/lib/ui/labels";
import { AuthStatusIcon } from "@/components/auth-status-icon";

export const dynamic = "force-dynamic";
export default async function RegisterPage({ searchParams }: { searchParams: Promise<{ invite?: string }> }) {
  const token = (await searchParams).invite ?? "";
  if (!token) return <AuthFrame><AuthForm mode="register" /></AuthFrame>;
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) return <InviteUnavailable />;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("preview_invitation", { p_token: token });
  const invite = data?.[0];
  if (error || !invite) return <InviteUnavailable />;
  return <AuthFrame><AuthForm mode="register" invitation={{ token, workspaceName: invite.workspace_name, role: roleLabel(invite.requested_role), email: invite.intended_email, inviterName: invite.inviter_name, expiresAt: invite.expires_at }} /></AuthFrame>;
}

function InviteUnavailable() {
  return <AuthFrame><section className="auth-card auth-result-card" aria-labelledby="invite-unavailable-title"><AuthStatusIcon kind="warning" /><h1 id="invite-unavailable-title">Invitation unavailable</h1><p>This invitation link is invalid, expired, revoked or already used. Ask the workspace administrator for a new invitation.</p><Link className="auth-action-link" href="/login">Back to sign in</Link></section></AuthFrame>;
}
