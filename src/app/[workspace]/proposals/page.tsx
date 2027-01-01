import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { ProposalList } from "./list";

export default async function ProposalsPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params; const supabase = await createClient(); const { data: { user } } = await supabase.auth.getUser(); if (!user?.email_confirmed_at) redirect("/login");
  const { data: org } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).maybeSingle(); if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle(); if (!member) notFound();
  return <ProposalList orgId={org.id} workspace={org.slug} currentUserId={user.id} role={member.role} />;
}
