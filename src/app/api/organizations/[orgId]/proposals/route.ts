import { z } from "zod";
import { privateJson } from "@/lib/supabase/response";
import { commercialSchema, intakeSchema, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { canonicalCommercial } from "@/lib/proposals/commercial";
import { validateDraftPayload } from "@/lib/intake/validate";
import { proposalReference } from "@/lib/intake/fields";
import { resolvedClientContactName, resolvedSalespersonName } from "@/lib/proposals/identity";
import type { ProposalStatus } from "@/lib/db/database.types";

const STATUSES = new Set(["draft", "in_review", "approved", "released", "changes_requested", "rejected", "archived"]);

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const url = new URL(request.url); const search = (url.searchParams.get("q") ?? "").trim().slice(0, 120); const status = url.searchParams.get("status");
  const view = url.searchParams.get("view") ?? "";
  let query = context.supabase.from("proposals").select("id,client_id,title,status,owner_id,created_by,owner_epoch,current_version_id,updated_at,archived_at").eq("org_id", orgId);
  if (status && STATUSES.has(status) && status !== "archived") query = query.eq("status", status as ProposalStatus);
  if (status === "archived" || view === "archived") query = query.eq("status", "archived");
  else query = query.is("archived_at", null);
  if (view === "my") query = query.eq("owner_id", context.user.id);
  const { data: proposals, error } = await query.order("updated_at", { ascending: false }).limit(100);
  if (error) return privateJson({ error: "Proposals could not be loaded." }, 500);
  const rows = proposals ?? [];
  const clientIds = [...new Set(rows.map((p) => p.client_id))];
  const versionIds = [...new Set(rows.map((p) => p.current_version_id))];
  const ownerIds = [...new Set(rows.map((p) => p.owner_id))];
  const [{ data: clients }, { data: versions }, { data: assignments }] = await Promise.all([
    clientIds.length ? context.supabase.from("clients").select("id,company_name,contact_name").eq("org_id", orgId).in("id", clientIds) : Promise.resolve({ data: [] }),
    versionIds.length ? context.supabase.from("proposal_versions").select("id,version_no").eq("org_id", orgId).in("id", versionIds) : Promise.resolve({ data: [] }),
    versionIds.length ? context.supabase.from("proposal_review_assignments").select("proposal_id,version_id,reviewer_id,assignment_no").eq("org_id", orgId).in("version_id", versionIds) : Promise.resolve({ data: [] }),
  ]);
  const latestReviewer = new Map<string, string>();
  for (const assignment of [...(assignments ?? [])].sort((a, b) => a.assignment_no - b.assignment_no)) latestReviewer.set(assignment.version_id, assignment.reviewer_id);
  const peopleIds = [...new Set([...ownerIds, ...latestReviewer.values()])];
  const { data: profiles } = peopleIds.length ? await context.supabase.from("profiles").select("id,full_name,email").in("id", peopleIds) : { data: [] };
  const nameFor = (id: string | undefined) => {
    if (!id) return "";
    const profile = profiles?.find((item) => item.id === id);
    return profile?.full_name || profile?.email || "Workspace member";
  };
  let items = rows.map((proposal) => {
    const reviewerId = latestReviewer.get(proposal.current_version_id) ?? null;
    return {
      ...proposal,
      reference: proposalReference(proposal.id),
      version_no: versions?.find((version) => version.id === proposal.current_version_id)?.version_no ?? 1,
      owner_name: nameFor(proposal.owner_id),
      reviewer_id: reviewerId,
      reviewer_name: reviewerId ? nameFor(reviewerId) : "",
      client: clients?.find((client) => client.id === proposal.client_id) ?? null,
    };
  });
  if (search) {
    const q = search.toLowerCase();
    items = items.filter((item) => `${item.title} ${item.client?.company_name ?? ""} ${item.reference}`.toLowerCase().includes(q) || item.title.toLowerCase().includes(q));
  }
  if (view === "assigned") items = items.filter((item) => item.reviewer_id === context.user.id && item.status === "in_review");
  return privateJson({ proposals: items, currentUserId: context.user.id, role: context.member.role });
}

const createInput = z.object({ clientId: z.string().uuid(), title: z.string().trim().min(2).max(180), intake: intakeSchema, commercial: commercialSchema }).strict();
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const parsed = createInput.safeParse(await request.json().catch(() => null)); if (!parsed.success) return privateJson({ error: "Review the proposal title and intake fields." }, 400);
  const checked = validateDraftPayload(parsed.data.intake, parsed.data.commercial);
  if (!checked.ok) return privateJson({ error: checked.error, issues: checked.issues }, 400);
  const [{ data: client }, { data: profile }] = await Promise.all([
    context.supabase.from("clients").select("company_name,contact_name").eq("org_id", orgId).eq("id", parsed.data.clientId).maybeSingle(),
    context.supabase.from("profiles").select("full_name,email").eq("id", context.user.id).maybeSingle(),
  ]);
  const intake = {
    ...checked.intake,
    client_name: resolvedClientContactName({ intakeContact: checked.intake.client_name, clientContact: client?.contact_name, companyName: client?.company_name ?? checked.intake.company_name }),
    salesperson_name: resolvedSalespersonName({ intakeName: checked.intake.salesperson_name, profileName: profile?.full_name, email: profile?.email ?? context.user.email }),
  };
  let commercial; try { commercial = canonicalCommercial(checked.commercial); } catch (error) { return privateJson({ error: error instanceof Error ? error.message : "Invalid commercial values." }, 400); }
  const { data, error } = await context.supabase.rpc("create_proposal", { p_org_id: orgId, p_client_id: parsed.data.clientId, p_title: parsed.data.title, p_intake: intake, p_commercial: commercial });
  if (error || !data?.[0]) return privateJson({ error: "Proposal could not be created. Confirm the client belongs to this workspace." }, error?.code === "42501" ? 403 : 400);
  return privateJson({ proposalId: data[0].proposal_id, versionId: data[0].version_id }, 201);
}
