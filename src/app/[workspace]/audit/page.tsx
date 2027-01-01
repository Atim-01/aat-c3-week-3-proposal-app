import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { AuditPanel } from "./panel";
export default async function AuditPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params; const supabase = await createClient(); const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) redirect("/login");
  const { data: org } = await supabase.from("organizations").select("id").eq("slug", workspace).maybeSingle(); if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!member || !["owner", "admin"].includes(member.role)) notFound();
  return <section className="workspace-content"><p className="eyebrow">Governance</p><h1>Audit &amp; usage</h1><p>Search the append-only workspace activity log. Sensitive payloads and credentials are not displayed.</p><AuditPanel orgId={org.id} /></section>;
}
