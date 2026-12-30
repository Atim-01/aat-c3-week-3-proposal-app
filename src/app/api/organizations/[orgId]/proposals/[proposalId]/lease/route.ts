import { z } from "zod";
import { randomBytes } from "node:crypto";
import { privateJson } from "@/lib/supabase/response";
import { hashOpaque, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const acquireInput = z.object({ versionId: z.string().uuid(), instanceId: z.string().uuid(), takeover: z.boolean().default(false) }).strict();
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const parsed = acquireInput.safeParse(await request.json().catch(() => null)); if (!parsed.success) return privateJson({ error: "Invalid editing session." }, 400);
  const token = randomBytes(32).toString("hex");
  const { data, error } = await context.supabase.rpc("acquire_draft_lease", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId, p_client_instance_id: parsed.data.instanceId, p_token_hash_hex: hashOpaque(token), p_takeover: parsed.data.takeover });
  if (error || !data?.[0]) return privateJson({ error: "Editing access could not be checked." }, 403);
  const lease = data[0];
  return privateJson({ ...lease, token: lease.acquired ? token : null });
}

const heartbeatInput = z.object({ versionId: z.string().uuid(), instanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/), fence: z.number().int().positive(), ownerEpoch: z.number().int().positive(), idleSeconds: z.number().int().min(0).max(3600) }).strict();
export async function PUT(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const parsed = heartbeatInput.safeParse(await request.json().catch(() => null)); if (!parsed.success) return privateJson({ error: "Invalid editing lease." }, 400);
  const { data, error } = await context.supabase.rpc("heartbeat_draft_lease", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId, p_client_instance_id: parsed.data.instanceId, p_token_hash_hex: hashOpaque(parsed.data.token), p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch, p_idle_seconds: parsed.data.idleSeconds });
  if (error) return privateJson({ error: "Editing access expired or was replaced. Reload the latest saved version." }, 409);
  return privateJson({ expiresAt: data });
}

const releaseInput = z.object({ versionId: z.string().uuid(), instanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/), fence: z.number().int().positive() }).strict();
export async function DELETE(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const parsed = releaseInput.safeParse(await request.json().catch(() => null)); if (!parsed.success) return privateJson({ error: "Invalid editing lease." }, 400);
  const { data, error } = await context.supabase.rpc("release_draft_lease", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId, p_client_instance_id: parsed.data.instanceId, p_token_hash_hex: hashOpaque(parsed.data.token), p_fence: parsed.data.fence });
  if (error) return privateJson({ error: "Editing lease could not be released." }, 409);
  return privateJson({ released: data });
}
