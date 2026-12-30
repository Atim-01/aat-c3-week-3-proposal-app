import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ClientPanel } from "./panel";

export default async function ClientsPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params; const supabase = await createClient(); const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) redirect("/login");
  const { data: org } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).maybeSingle(); if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle(); if (!member) notFound();
  return <main className="workspace-shell"><header className="workspace-header"><Link className="brand" href="/workspaces"><span className="brand-mark">P</span> Proposal Platform</Link><div className="header-actions"><Link href={`/${org.slug}/overview`}>{org.display_name}</Link><form action="/api/auth/logout" method="post"><button className="quiet-button">Sign out</button></form></div></header><section className="workspace-content"><p className="eyebrow">Workspace · Clients</p><h1>Client directory</h1><p>Maintain the verified contact details used by proposal drafts.</p><ClientPanel orgId={org.id} /></section></main>;
}
