import { createClient } from "@/lib/supabase/server";
import { notFound, redirect } from "next/navigation";
import { TeamPanel } from "@/app/[workspace]/team/panel";

export const dynamic = "force-dynamic";
export default async function TeamPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (!user.email_confirmed_at) redirect("/verify");
  const { data: org } = await supabase.from("organizations").select("id,display_name").eq("slug", workspace).maybeSingle();
  if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!member || !["owner", "admin"].includes(member.role)) notFound();
  return <TeamPanel orgId={org.id} role={member.role} workspaceName={org.display_name} />;
}
