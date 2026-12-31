import { z } from "zod";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const getSchema = z.object({ versionId: z.string().uuid() }).strict();
const saveSchema = z.object({
  versionId: z.string().uuid(), clientInstanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/),
  fence: z.number().int().positive(), ownerEpoch: z.number().int().nonnegative(), expectedRevision: z.number().int().nonnegative(),
  deliveryMode: z.enum(["export_only", "email"]), recipientEmail: z.string().max(320), subject: z.string().max(180), body: z.string().max(12000), confirmed: z.boolean(),
}).strict();

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const input = getSchema.safeParse({ versionId: new URL(request.url).searchParams.get("versionId") });
  if (!input.success) return privateJson({ error: "Delivery preference version is invalid." }, 400);
  const { data, error } = await workspace.supabase.rpc("get_proposal_delivery_preferences", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: input.data.versionId });
  if (error) return privateJson({ error: "Delivery preferences are unavailable." }, 404);
  return privateJson(data);
}

export async function PUT(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const input = saveSchema.safeParse(await readJson(request).catch(() => null));
  if (!input.success) return privateJson({ error: "Delivery preferences are invalid." }, 400);
  const value = input.data;
  const { data, error } = await workspace.supabase.rpc("save_proposal_delivery_preferences", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: value.versionId,
    p_client_instance_id: value.clientInstanceId, p_token_hash_hex: value.token,
    p_fence: value.fence, p_owner_epoch: value.ownerEpoch, p_expected_revision: value.expectedRevision,
    p_delivery_mode: value.deliveryMode, p_recipient_email: value.recipientEmail,
    p_subject: value.subject, p_body: value.body, p_confirmed: value.confirmed,
  });
  if (error) return privateJson({ error: "The lease, revision, owner and recipient could not be verified." }, 409);
  return privateJson(data);
}
