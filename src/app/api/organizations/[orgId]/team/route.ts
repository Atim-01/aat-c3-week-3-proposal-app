import { createClient } from "@/lib/supabase/server";
import { inviteSchema, memberSchema } from "@/lib/validation/auth";
import { originAllowed, privateJson, readJson } from "@/lib/supabase/response";
import { appUrl } from "@/lib/app-origin";
import { createHash, randomBytes } from "node:crypto";

export async function GET(_request: Request, context: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await context.params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return privateJson({ error: "Verified sign in required." }, 401);
  const [{ data: members, error }, { data: invitations }] = await Promise.all([
    supabase.rpc("list_team_members", { p_org_id: orgId }),
    supabase.rpc("list_open_invitations", { p_org_id: orgId }),
  ]);
  if (error) return privateJson({ error: "Team access denied." }, 403);
  return privateJson({ members, invitations: invitations ?? [] });
}

export async function POST(request: Request, context: { params: Promise<{ orgId: string }> }) {
  if (!originAllowed(request)) return privateJson({ error: "Request rejected." }, 403);
  let body: unknown; try { body = await readJson(request); } catch { return privateJson({ error: "Invalid request." }, 400); }
  const parsed = inviteSchema.safeParse(body);
  if (!parsed.success) return privateJson({ error: "Check the invitation details." }, 400);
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
  return privateJson({ invitation: data[0], inviteUrl, emailDelivery: "unavailable-until-smtp-configured" }, 201);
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
