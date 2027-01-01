import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { AuthFrame } from "@/app/auth-frame";
import { InvitationAcceptAction } from "@/app/accept-invitation/action";
import { roleLabel } from "@/lib/ui/labels";
import { AuthStatusIcon } from "@/components/auth-status-icon";

export const dynamic = "force-dynamic";
export default async function AcceptInvitationPage({ searchParams }: { searchParams: Promise<{ token?: string; verification?: string }> }) {
  const params = await searchParams;
  const token = params.token ?? "";
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) return <Unavailable />;
  const supabase = await createClient();
  const [{ data: { user } }, { data, error }] = await Promise.all([
    supabase.auth.getUser(),
    supabase.rpc("preview_invitation", { p_token: token }),
  ]);
  const invitation = data?.[0];
  if (error || !invitation) return <Unavailable />;
  const returnTo = `/accept-invitation?token=${token}`;
  const summary = <div className="invitation-summary"><strong>{invitation.workspace_name}</strong><span>Role: {roleLabel(invitation.requested_role)}</span><span>Invited by {invitation.inviter_name}</span><span>Expires {new Intl.DateTimeFormat("en", { day: "numeric", month: "short", year: "numeric" }).format(new Date(invitation.expires_at))}</span></div>;
  if (!user) return <AuthFrame><section className="auth-card invitation-card" aria-labelledby="invitation-title"><AuthStatusIcon kind="users" /><h1 id="invitation-title">You’ve been invited!</h1><p className="auth-description">Join {invitation.workspace_name} and start collaborating with your team.</p>{summary}<div className="auth-form invitation-actions"><Link className="primary-button auth-submit" href={`/register?invite=${token}`}>Create account &amp; join workspace</Link><Link className="auth-action-link" href={`/login?returnTo=${encodeURIComponent(returnTo)}`}>Already have an account? Sign in</Link></div></section></AuthFrame>;
  if (!user.email_confirmed_at) return <AuthFrame><section className="auth-card auth-result-card" aria-labelledby="invite-verification-title"><AuthStatusIcon kind="verified" /><h1 id="invite-verification-title">Email verification required</h1><p>Your account must have a verified email before you can join this workspace.</p>{summary}<Link className="auth-action-link" href="/verify">Continue to email verification</Link></section></AuthFrame>;
  if ((user.email ?? "").toLowerCase() !== invitation.intended_email.toLowerCase()) return <AuthFrame><section className="auth-card auth-result-card" aria-labelledby="invite-account-title"><AuthStatusIcon kind="warning" /><h1 id="invite-account-title">Switch accounts to continue</h1><p>This invitation is for a different email address. Sign out, then sign in with the account invited to this workspace.</p>{summary}<form className="invitation-actions" action="/api/auth/logout" method="post"><input type="hidden" name="returnTo" value={`/login?returnTo=${encodeURIComponent(returnTo)}`} /><button className="primary-button auth-submit">Sign out and continue</button></form></section></AuthFrame>;
  return <AuthFrame><section className="auth-card invitation-card" aria-labelledby="invitation-title"><AuthStatusIcon kind="users" /><h1 id="invitation-title">Join your team</h1><p className="auth-description">Review the invitation and accept to join this workspace.</p>{summary}{params.verification === "unavailable" && <p className="auth-alert is-error" role="alert">The email verification link could not be completed. Sign in with your verified account to continue.</p>}<InvitationAcceptAction token={token} /></section></AuthFrame>;
}

function Unavailable() {
  return <AuthFrame><section className="auth-card auth-result-card" aria-labelledby="invite-unavailable-title"><AuthStatusIcon kind="warning" /><h1 id="invite-unavailable-title">Invitation unavailable</h1><p>This invitation link is invalid, expired, revoked or already used. Ask the workspace administrator for a new invitation.</p><Link className="auth-action-link" href="/login">Back to sign in</Link></section></AuthFrame>;
}
