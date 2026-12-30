import { z } from "zod";
import { privateJson } from "@/lib/supabase/response";
import { commercialSchema, intakeSchema, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { canonicalCommercial } from "@/lib/proposals/commercial";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const url = new URL(request.url); const search = (url.searchParams.get("q") ?? "").trim().slice(0, 120); const status = url.searchParams.get("status");
  let query = context.supabase.from("proposals").select("id,client_id,title,status,owner_id,created_by,owner_epoch,current_version_id,updated_at,archived_at").eq("org_id", orgId);
  if (status === "draft" || status === "archived") query = query.eq("status", status);
  if (!status || status !== "archived") query = query.is("archived_at", null);
  if (search) query = query.ilike("title", `%${search.replaceAll("%", "\\%").replaceAll("_", "\\_")}%`);
  const { data: proposals, error } = await query.order("updated_at", { ascending: false }).limit(100);
  if (error) return privateJson({ error: "Proposals could not be loaded." }, 500);
  const clientIds = [...new Set((proposals ?? []).map((p) => p.client_id))];
  const { data: clients } = clientIds.length ? await context.supabase.from("clients").select("id,company_name,contact_name").eq("org_id", orgId).in("id", clientIds) : { data: [] };
  return privateJson({ proposals: (proposals ?? []).map((p) => ({ ...p, client: clients?.find((c) => c.id === p.client_id) ?? null })) });
}

const createInput = z.object({ clientId: z.string().uuid(), title: z.string().trim().min(2).max(180), intake: intakeSchema, commercial: commercialSchema }).strict();
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const parsed = createInput.safeParse(await request.json().catch(() => null)); if (!parsed.success) return privateJson({ error: "Review the proposal title and intake fields." }, 400);
  if (parsed.data.intake.client_email && !z.string().email().safeParse(parsed.data.intake.client_email).success) return privateJson({ error: "Enter a valid client email or leave it blank." }, 400);
  if (parsed.data.intake.date_of_call && (!/^\d{4}-\d{2}-\d{2}$/.test(parsed.data.intake.date_of_call) || parsed.data.intake.date_of_call > new Date().toISOString().slice(0, 10))) return privateJson({ error: "Call date must be valid and cannot be in the future." }, 400);
  if (parsed.data.commercial.kind === "range" && BigInt(parsed.data.commercial.minimum_minor) > BigInt(parsed.data.commercial.maximum_minor)) return privateJson({ error: "Price range maximum must be at least the minimum." }, 400);
  const intake = { ...parsed.data.intake, salesperson_name: context.user.user_metadata.full_name ?? context.user.email ?? "" };
  let commercial; try { commercial = canonicalCommercial(parsed.data.commercial); } catch (error) { return privateJson({ error: error instanceof Error ? error.message : "Invalid commercial values." }, 400); }
  const { data, error } = await context.supabase.rpc("create_proposal", { p_org_id: orgId, p_client_id: parsed.data.clientId, p_title: parsed.data.title, p_intake: intake, p_commercial: commercial });
  if (error || !data?.[0]) return privateJson({ error: "Proposal could not be created. Confirm the client belongs to this workspace." }, error?.code === "42501" ? 403 : 400);
  return privateJson({ proposalId: data[0].proposal_id, versionId: data[0].version_id }, 201);
}
