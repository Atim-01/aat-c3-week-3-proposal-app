import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { SettingsPanel } from "./panel";

export default async function SettingsPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) redirect("/login");
  const { data: org } = await supabase.from("organizations").select("id,display_name").eq("slug", workspace).maybeSingle();
  if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!member || !["owner", "admin"].includes(member.role)) notFound();
  return <section className="workspace-content"><div className="page-title-row"><div><p className="eyebrow">Workspace administration</p><h1>Workspace settings</h1><p>Manage supported proposal branding, default currency and the organization AI budget.</p></div><span className="role-pill">{member.role === "owner" ? "Organization owner" : "Administrator"}</span></div><SettingsPanel orgId={org.id} /></section>;
}
