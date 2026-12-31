import { z } from "zod";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const schema = z.object({ versionId: z.string().uuid(), expectedHash: z.string().regex(/^[a-f0-9]{64}$/), requestKey: z.string().uuid() }).strict();
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const parsed = schema.safeParse(await readJson(request).catch(() => null));
  if (!parsed.success) return privateJson({ error: "The approved snapshot reference is invalid." }, 400);
  const { data, error } = await workspace.supabase.rpc("start_proposal_revision", { p_org_id: orgId, p_proposal_id: proposalId, p_expected_version_id: parsed.data.versionId, p_expected_hash_hex: parsed.data.expectedHash, p_request_key: parsed.data.requestKey });
  if (error) return privateJson({ error: "A new editable revision could not be created. The proposal may have changed or may not be assigned to this account." }, 409);
  return privateJson({ revision: data?.[0] ?? null }, 201);
}
