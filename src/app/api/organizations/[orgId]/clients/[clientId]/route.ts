import { z } from "zod";
import { notifyWorkflowEvent } from "@/lib/notifications/dispatch";
import { privateJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
const canAssignClients = (role: string) => ["owner", "admin", "manager"].includes(role);
const assignedSalesRepId = z.union([z.string().uuid(), z.null()]).optional();
const clientInput = z.object({ companyName: z.string().trim().min(2).max(160), contactName: z.string().trim().min(1).max(120), contactEmail: z.union([z.literal(""), z.string().trim().email().max(320)]), industry: z.string().trim().max(120).default(""), assignedSalesRepId }).strict();
export async function PATCH(request: Request, { params }: { params: Promise<{ orgId: string; clientId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, clientId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  if (!z.string().uuid().safeParse(clientId).success) return privateJson({ error: "Invalid client reference." }, 400);
  const parsed = clientInput.safeParse(await request.json().catch(() => null)); if (!parsed.success) return privateJson({ error: "Enter valid company and contact details." }, 400);
  const setAssignment = parsed.data.assignedSalesRepId !== undefined;
  if (setAssignment && !canAssignClients(context.member.role)) return privateJson({ error: "Only owners, admins and sales managers can assign a client." }, 403);
  const { data: existing } = setAssignment ? await context.supabase.from("clients").select("assigned_to").eq("org_id", orgId).eq("id", clientId).maybeSingle() : { data: null };
  const { error } = await context.supabase.rpc("update_client", { p_org_id: orgId, p_client_id: clientId, p_company_name: parsed.data.companyName, p_contact_name: parsed.data.contactName, p_contact_email: parsed.data.contactEmail.toLowerCase(), p_industry: parsed.data.industry, p_assigned_to: setAssignment ? parsed.data.assignedSalesRepId ?? null : null, p_set_assignment: setAssignment });
  if (error) return privateJson({ error: "Client could not be updated. Confirm workspace access and permissions." }, 403);
  if (setAssignment && parsed.data.assignedSalesRepId && parsed.data.assignedSalesRepId !== existing?.assigned_to) {
    await notifyWorkflowEvent(context.supabase, request, { orgId, eventKind: "client.assigned", resourceId: clientId });
  }
  return privateJson({ updated: true });
}
export async function DELETE(request: Request, { params }: { params: Promise<{ orgId: string; clientId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, clientId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  if (!z.string().uuid().safeParse(clientId).success) return privateJson({ error: "Invalid client reference." }, 400);
  const { error } = await context.supabase.rpc("archive_client", { p_org_id: orgId, p_client_id: clientId });
  if (error) return privateJson({ error: "Client could not be archived. Confirm workspace access and permissions." }, 403);
  return privateJson({ archived: true });
}
