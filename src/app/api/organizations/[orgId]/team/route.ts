import { createClient } from "@/lib/supabase/server";
import { inviteSchema, memberSchema } from "@/lib/validation/auth";
import { originAllowed, privateJson, readJson } from "@/lib/supabase/response";
import { appUrl } from "@/lib/app-origin";
import { createHash, randomBytes } from "node:crypto";
import { InvitationEmailError, sendInvitationEmail } from "@/lib/invitations/email";
import { roleLabel } from "@/lib/ui/labels";

export async function GET(_request: Request, context: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await context.params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return privateJson({ error: "Verified sign in required." }, 401);
  const [{ data: members, error }, { data: history, error: inviteError }] = await Promise.all([
    supabase.rpc("list_team_members", { p_org_id: orgId }),
    supabase.rpc("list_invitation_history", { p_org_id: orgId }),
  ]);
  if (error) return privateJson({ error: "Team access denied." }, 403);
  let invitations = history;
  if (inviteError) {
    // Keep existing link-only functionality available until the additive
    // invitation history migration has been applied to the local database.
    const fallback = await supabase.rpc("list_open_invitations", { p_org_id: orgId });
    if (fallback.error) return privateJson({ error: "Team access denied." }, 403);
    invitations = (fallback.data ?? []).map((item) => ({ ...item, accepted_at: null, revoked_at: null, status: "pending", email_status: "not_sent" }));
  }
  return privateJson({ members, invitations: invitations ?? [] });
}

export async function POST(request: Request, context: { params: Promise<{ orgId: string }> }) {
  if (!originAllowed(request)) return privateJson({ error: "Request rejected." }, 403);
  let body: unknown; try { body = await readJson(request); } catch { return privateJson({ error: "Invalid request." }, 400); }
  const parsed = inviteSchema.safeParse(body);
  if (!parsed.success) return privateJson({ error: "Check the invitation details." }, 400);
  const action = body && typeof body === "object" && "action" in body ? (body as { action?: unknown }).action : "link";
  if (action !== "link" && action !== "send") return privateJson({ error: "Choose whether to send an email or create a link." }, 400);
  const { orgId } = await context.params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return privateJson({ error: "Verified sign in required." }, 401);
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const inviteUrl = appUrl(`/accept-invitation?token=${encodeURIComponent(token)}`, request);
  if (!inviteUrl) return privateJson({ error: "Application URL is not configured safely." }, 500);
  const { data, error } = await supabase.rpc("create_invitation", { p_org_id: orgId, p_email: parsed.data.email, p_role: parsed.data.role, p_token_hash: tokenHash });
  if (error || !data?.[0]) return privateJson({ error: "Invitation could not be created. Check your workspace permissions and existing invitations." }, 403);
  const invitation = data[0];
  if (action === "link") return privateJson({ invitation, inviteUrl, emailStatus: "not_sent" }, 201);

  const { data: contextRows, error: contextError } = await supabase.rpc("get_invitation_email_context", { p_org_id: orgId, p_invitation_id: invitation.invitation_id });
  const contextRow = contextRows?.[0];
  if (contextError || !contextRow) {
    await supabase.rpc("record_invitation_email_status", { p_org_id: orgId, p_invitation_id: invitation.invitation_id, p_status: "failed", p_provider_message_id: null });
    return privateJson({ invitation, inviteUrl, emailStatus: "failed", error: "The invitation exists, but the email could not be prepared. Copy the link or create a fresh invitation before retrying." }, 201);
  }
  let emailStatus: "accepted" | "failed" | "unknown" = "accepted";
  let providerMessageId: string | null = null;
  try {
    const result = await sendInvitationEmail({ to: contextRow.email, workspaceName: contextRow.workspace_name, inviterName: contextRow.inviter_name, role: roleLabel(contextRow.role), expiresAt: contextRow.expires_at, url: inviteUrl });
    providerMessageId = result.providerMessageId;
  } catch (error) {
    emailStatus = error instanceof InvitationEmailError ? error.outcome : "unknown";
  }
  const { error: statusError } = await supabase.rpc("record_invitation_email_status", { p_org_id: orgId, p_invitation_id: invitation.invitation_id, p_status: emailStatus, p_provider_message_id: providerMessageId });
  if (statusError) return privateJson({ invitation, inviteUrl, emailStatus: "unknown", error: "The invitation exists, but its email submission status could not be saved. Use the link below; check email status before retrying." }, 201);
  return privateJson({ invitation, inviteUrl, emailStatus, error: emailStatus === "accepted" ? undefined : emailStatus === "unknown" ? "The invitation exists, but the email outcome is unknown. Use the link below and check email status before retrying." : "The invitation exists, but email sending failed. Use the link below to share it manually." }, 201);
}

export async function PATCH(request: Request, context: { params: Promise<{ orgId: string }> }) {
  if (!originAllowed(request)) return privateJson({ error: "Request rejected." }, 403);
  let body: unknown; try { body = await readJson(request); } catch { return privateJson({ error: "Invalid request." }, 400); }
  const parsed = memberSchema.safeParse(body);
  if (!parsed.success) return privateJson({ error: "Invalid membership change." }, 400);
  const { orgId } = await context.params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return privateJson({ error: "Verified sign in required." }, 401);
  const { error } = await supabase.rpc("update_member_access", { p_org_id: orgId, p_user_id: parsed.data.userId, p_new_role: parsed.data.role, p_new_status: parsed.data.status });
  return error ? privateJson({ error: "Membership change denied." }, 403) : privateJson({ ok: true });
}
