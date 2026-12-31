import { createClient } from "@/lib/supabase/server";
import { privateJson } from "@/lib/supabase/response";

export async function GET(
  _request: Request,
  context: { params: Promise<{ orgId: string }> }
) {
  const { orgId } = await context.params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) {
    return privateJson({ error: "Verified sign in required." }, 401);
  }

  const { data, error } = await supabase.rpc("get_audit_categories", {
    p_org_id: orgId,
  });

  if (error) {
    return privateJson({ error: "Audit categories access denied." }, 403);
  }

  return privateJson({ categories: data });
}
