import { createClient } from "@/lib/supabase/server";
import { originAllowed, privateJson, readJson } from "@/lib/supabase/response";
import { z } from "zod";

export async function POST(request: Request, context: { params: Promise<{ orgId: string }> }) {
  if (!originAllowed(request)) return privateJson({ error: "Request rejected." }, 403);
  let body: unknown; try { body = await readJson(request); } catch { return privateJson({ error: "Invalid request." }, 400); }
  const parsed = z.object({ userId: z.string().uuid() }).safeParse(body);
  if (!parsed.success) return privateJson({ error: "Invalid owner." }, 400);
  const { orgId } = await context.params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return privateJson({ error: "Verified sign in required." }, 401);
  const { error } = await supabase.rpc("transfer_ownership", { p_org_id: orgId, p_new_owner_id: parsed.data.userId });
  return error ? privateJson({ error: "Ownership transfer denied." }, 403) : privateJson({ ok: true });
}
