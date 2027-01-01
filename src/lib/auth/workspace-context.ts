import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

export const getWorkspaceContext = cache(async (slug: string) => {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { supabase, user: null, org: null, member: null };
  const { data: org } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", slug).maybeSingle();
  if (!org) return { supabase, user, org: null, member: null };
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  return { supabase, user, org, member };
});
