import { z } from "zod";
import { notifyWorkflowEvent } from "@/lib/notifications/dispatch";
import { privateJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const canAssignClients = (role: string) => ["owner", "admin", "manager"].includes(role);
const assignedSalesRepId = z.union([z.string().uuid(), z.null()]).optional();
const clientInput = z.object({ companyName: z.string().trim().min(2).max(160), contactName: z.string().trim().min(1).max(120), contactEmail: z.union([z.literal(""), z.string().trim().email().max(320)]), industry: z.string().trim().max(120).default(""), assignedSalesRepId }).strict();

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const view = new URL(request.url).searchParams.get("view") === "archived" ? "archived" : "active";
  let query = context.supabase.from("clients").select("id,company_name,contact_name,contact_email,industry,created_by,assigned_to,created_at,archived_at").eq("org_id", orgId);
  query = view === "archived" ? query.not("archived_at", "is", null) : query.is("archived_at", null);
  const { data, error } = await query.order("company_name");
  if (error) return privateJson({ error: "Clients could not be loaded." }, 500);
  const assignedIds = [...new Set((data ?? []).map((client) => client.assigned_to).filter((id): id is string => Boolean(id)))];
  const { data: profiles } = assignedIds.length ? await context.supabase.from("profiles").select("id,full_name,email").in("id", assignedIds) : { data: [] };
  const names = new Map((profiles ?? []).map((profile) => [profile.id, profile.full_name || profile.email]));
  const clients = (data ?? []).map((client) => ({ ...client, assigned_sales_rep_name: client.assigned_to ? names.get(client.assigned_to) ?? "Assigned Sales Rep" : null }));
  const canAssign = canAssignClients(context.member.role);
  let salesReps: { user_id: string; full_name: string; email: string }[] = [];
  if (canAssign) {
    const listed = await context.supabase.rpc("list_assignable_sales_reps", { p_org_id: orgId });
    if (listed.error) return privateJson({ error: "Clients could not be loaded." }, 500);
    salesReps = listed.data ?? [];
  }
  return privateJson({ clients, currentUserId: context.user.id, canManage: canAssign, canAssign, salesReps, view });
}
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const parsed = clientInput.safeParse(await request.json().catch(() => null)); if (!parsed.success) return privateJson({ error: "Enter a company and contact name, plus a valid optional email." }, 400);
  if (parsed.data.assignedSalesRepId !== undefined && !canAssignClients(context.member.role)) return privateJson({ error: "Only owners, admins and sales managers can assign a client." }, 403);
  const { data, error } = await context.supabase.rpc("create_client", { p_org_id: orgId, p_company_name: parsed.data.companyName, p_contact_name: parsed.data.contactName, p_contact_email: parsed.data.contactEmail.toLowerCase(), p_industry: parsed.data.industry, p_assigned_to: parsed.data.assignedSalesRepId ?? null });
  if (error) return privateJson({ error: "Client could not be saved. Check workspace access and details." }, error.code === "42501" ? 403 : 400);
  if (parsed.data.assignedSalesRepId) {
    await notifyWorkflowEvent(context.supabase, request, { orgId, eventKind: "client.assigned", resourceId: data });
  }
  return privateJson({ clientId: data }, 201);
}
