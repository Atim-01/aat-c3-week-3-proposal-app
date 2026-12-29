import { createClient } from "@/lib/supabase/server";
import { organizationSchema } from "@/lib/validation/auth";
import { originAllowed, privateJson, readJson } from "@/lib/supabase/response";

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return privateJson({ error: "Sign in with a verified account." }, 401);
  const { data, error } = await supabase.from("memberships").select("org_id,role,status,organizations(id,slug,display_name,state)").eq("user_id", user.id).eq("status", "active");
  if (error) return privateJson({ error: "Workspace list unavailable." }, 500);
  return privateJson({ workspaces: data });
}

export async function POST(request: Request) {
  if (!originAllowed(request)) return privateJson({ error: "Request rejected." }, 403);
  let body: unknown; try { body = await readJson(request); } catch { return privateJson({ error: "Invalid request." }, 400); }
  const parsed = organizationSchema.safeParse(body);
  if (!parsed.success) return privateJson({ error: "Workspace name must be 2 to 100 characters." }, 400);
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) return privateJson({ error: "Verify your email before creating a workspace." }, 401);
  const { data, error } = await supabase.rpc("create_organization", { p_display_name: parsed.data.name });
  if (error || !data?.[0]) return privateJson({ error: "Workspace could not be created." }, 403);
  return privateJson({ workspace: data[0] }, 201);
}
