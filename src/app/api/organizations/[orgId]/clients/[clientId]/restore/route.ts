import { z } from "zod";
import { privateJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; clientId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, clientId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  if (!z.string().uuid().safeParse(clientId).success) return privateJson({ error: "Invalid client reference." }, 400);
  const { error } = await context.supabase.rpc("restore_client", { p_org_id: orgId, p_client_id: clientId });
  if (error) return privateJson({ error: "Client could not be restored. Confirm workspace access and permissions." }, 403);
  return privateJson({ restored: true, clientId });
}
