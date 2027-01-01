import { createClient } from "@/lib/supabase/server";
import { privateJson } from "@/lib/supabase/response";
import { dashboardErrorResponse } from "@/lib/dashboard/errors";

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

  const { data, error } = await supabase.rpc("get_dashboard_stats", {
    p_org_id: orgId,
  });

  if (error) {
    // Keep expected permission failures distinct from database/service faults.
    // The database detail stays server-side for diagnosis.
    console.error("Dashboard statistics RPC failed", { code: error.code, message: error.message });
    const failure = dashboardErrorResponse(error.code);
    return privateJson({ error: failure.error }, failure.status);
  }

  return privateJson({ stats: data });
}
