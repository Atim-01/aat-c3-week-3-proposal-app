import { createClient } from "@/lib/supabase/server";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { TeamPanel } from "@/app/[workspace]/team/panel";

export const dynamic = "force-dynamic";
export default async function TeamPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params; const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser(); if (!user) redirect("/login"); if (!user.email_confirmed_at) redirect("/verify");
  const { data: orgs } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).limit(1);
  const org = orgs?.[0]; if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").limit(1);
  if (!member?.[0] || !["owner", "admin"].includes(member[0].role)) notFound();
  return <main className="workspace-shell"><header className="workspace-header"><Link className="brand" href="/workspaces"><span className="brand-mark">P</span> Proposal Platform</Link><Link href={`/${org.slug}/overview`}>{org.display_name}</Link></header><section className="workspace-content"><p className="eyebrow">Team administration</p><h1>Manage workspace access</h1><p>Changes apply immediately and are enforced by database permissions.</p><TeamPanel orgId={org.id} role={member[0].role} /></section></main>;
}
