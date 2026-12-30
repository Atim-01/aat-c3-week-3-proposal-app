import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { NewProposalForm } from "./form";
export default async function NewProposalPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params; const supabase = await createClient(); const { data: { user } } = await supabase.auth.getUser(); if (!user?.email_confirmed_at) redirect("/login");
  const { data: org } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).maybeSingle(); if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle(); if (!member) notFound();
  const { data: clients } = await supabase.from("clients").select("id,company_name,contact_name,contact_email").eq("org_id", org.id).is("archived_at", null).order("company_name");
  return <main className="workspace-shell"><header className="workspace-header"><Link className="brand" href="/workspaces"><span className="brand-mark">P</span> Proposal Platform</Link><Link href={`/${org.slug}/proposals`}>Back to proposals</Link></header><section className="workspace-content"><p className="eyebrow">New draft · {org.display_name}</p><h1>Proposal intake</h1><p>Unknown information can remain blank. Pricing starts as an explicit TBD unless you enter verified values.</p>{clients?.length ? <NewProposalForm orgId={org.id} workspace={org.slug} clients={clients} /> : <div className="empty-state"><p>Add a client record before starting a proposal.</p><Link href={`/${org.slug}/clients`}>Open client directory</Link></div>}</section></main>;
}
