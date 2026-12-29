import { createClient } from "@/lib/supabase/server";
import { originAllowed, privateJson } from "@/lib/supabase/response";
import { z } from "zod";

export async function DELETE(request: Request, context: { params: Promise<{ orgId: string; invitationId: string }> }) {
  if (!originAllowed(request)) return privateJson({ error: "Request rejected." }, 403);
  const { orgId, invitationId } = await context.params;
  if (!z.string().uuid().safeParse(invitationId).success) return privateJson({ error: "Invitation unavailable." }, 400);
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return privateJson({ error: "Verified sign in required." }, 401);
  const { error } = await supabase.rpc("revoke_invitation", { p_org_id: orgId, p_invitation_id: invitationId });
  return error ? privateJson({ error: "Invitation unavailable." }, 403) : privateJson({ ok: true });
}
