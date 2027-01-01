import { z } from "zod";
import { privateJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const clientInput = z.object({ companyName: z.string().trim().min(2).max(160), contactName: z.string().trim().min(1).max(120), contactEmail: z.union([z.literal(""), z.string().trim().email().max(320)]), industry: z.string().trim().max(120).default("") }).strict();
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const view = new URL(request.url).searchParams.get("view") === "archived" ? "archived" : "active";
  let query = context.supabase.from("clients").select("id,company_name,contact_name,contact_email,industry,created_by,created_at,archived_at").eq("org_id", orgId);
  query = view === "archived" ? query.not("archived_at", "is", null) : query.is("archived_at", null);
  const { data, error } = await query.order("company_name");
  if (error) return privateJson({ error: "Clients could not be loaded." }, 500);
  return privateJson({ clients: data ?? [], currentUserId: context.user.id, canManage: ["owner","admin","manager"].includes(context.member.role), view });
}
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const parsed = clientInput.safeParse(await request.json().catch(() => null)); if (!parsed.success) return privateJson({ error: "Enter a company and contact name, plus a valid optional email." }, 400);
  const { data, error } = await context.supabase.rpc("create_client", { p_org_id: orgId, p_company_name: parsed.data.companyName, p_contact_name: parsed.data.contactName, p_contact_email: parsed.data.contactEmail.toLowerCase(), p_industry: parsed.data.industry });
  if (error) return privateJson({ error: "Client could not be saved. Check workspace access and details." }, error.code === "42501" ? 403 : 400);
  return privateJson({ clientId: data }, 201);
}
