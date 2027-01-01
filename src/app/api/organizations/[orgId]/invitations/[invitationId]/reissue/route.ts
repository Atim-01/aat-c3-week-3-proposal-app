import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { appUrl } from "@/lib/app-origin";
import { originAllowed, privateJson } from "@/lib/supabase/response";
import { InvitationEmailError, sendInvitationEmail } from "@/lib/invitations/email";
import { roleLabel } from "@/lib/ui/labels";

export async function POST(request: Request, context: { params: Promise<{ orgId: string; invitationId: string }> }) {
  if (!originAllowed(request)) return privateJson({ error: "Request rejected." }, 403);
  const { orgId, invitationId } = await context.params;
  let body: unknown = {};
  try { body = await request.json(); } catch { /* Link-only reissue has an empty body. */ }
  const action = body && typeof body === "object" && "action" in body ? (body as { action?: unknown }).action : "link";
  if (action !== "link" && action !== "send") return privateJson({ error: "Choose whether to send an email or create a link." }, 400);
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return privateJson({ error: "Verified sign in required." }, 401);
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const inviteUrl = appUrl(`/accept-invitation?token=${encodeURIComponent(token)}`, request);
  if (!inviteUrl) return privateJson({ error: "Application URL is not configured safely." }, 500);
  const { data, error } = await supabase.rpc("reissue_invitation", { p_org_id: orgId, p_invitation_id: invitationId, p_token_hash: tokenHash });
  if (error || !data?.[0]) return privateJson({ error: "Invitation could not be reissued. Check workspace permissions and invitation status." }, 403);
  const invitation = data[0];
  if (action === "link") return privateJson({ invitation, inviteUrl, emailStatus: "not_sent" }, 201);
  const { data: contextRows, error: contextError } = await supabase.rpc("get_invitation_email_context", { p_org_id: orgId, p_invitation_id: invitation.invitation_id });
  const emailContext = contextRows?.[0];
  if (contextError || !emailContext) {
    await supabase.rpc("record_invitation_email_status", { p_org_id: orgId, p_invitation_id: invitation.invitation_id, p_status: "failed", p_provider_message_id: null });
    return privateJson({ invitation, inviteUrl, emailStatus: "failed", error: "A fresh invitation exists, but the email could not be prepared. Copy its link to share it manually." }, 201);
  }
  let emailStatus: "accepted" | "failed" | "unknown" = "accepted";
  let providerMessageId: string | null = null;
  try {
    const result = await sendInvitationEmail({ to: emailContext.email, workspaceName: emailContext.workspace_name, inviterName: emailContext.inviter_name, role: roleLabel(emailContext.role), expiresAt: emailContext.expires_at, url: inviteUrl });
    providerMessageId = result.providerMessageId;
  } catch (error) { emailStatus = error instanceof InvitationEmailError ? error.outcome : "unknown"; }
  const { error: statusError } = await supabase.rpc("record_invitation_email_status", { p_org_id: orgId, p_invitation_id: invitation.invitation_id, p_status: emailStatus, p_provider_message_id: providerMessageId });
  if (statusError) return privateJson({ invitation, inviteUrl, emailStatus: "unknown", error: "The new invitation exists, but its email submission status could not be saved. Check the inbox before trying again." }, 201);
  return privateJson({ invitation, inviteUrl, emailStatus, error: emailStatus === "accepted" ? undefined : emailStatus === "unknown" ? "The new invitation exists, but its email outcome is unknown. Share the link or check email status before retrying." : "The new invitation exists, but sending failed. Share the link manually." }, 201);
}
