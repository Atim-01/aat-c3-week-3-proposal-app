import { createClient } from "@/lib/supabase/server";
import { notFound, redirect } from "next/navigation";
import { Dashboard } from "./dashboard";
export const dynamic = "force-dynamic";
export default async function OverviewPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (!user.email_confirmed_at) redirect("/verify");
  const { data: org } = await supabase.from("organizations").select("id,slug").eq("slug", workspace).maybeSingle();
  if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!member) notFound();
  return <Dashboard orgId={org.id} workspace={org.slug} name={String(user.user_metadata.full_name ?? user.email ?? "there")} role={member.role} />;
}
