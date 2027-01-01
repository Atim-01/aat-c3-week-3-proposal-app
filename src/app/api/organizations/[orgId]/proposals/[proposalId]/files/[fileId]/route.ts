import { z } from "zod";
import { privateJson } from "@/lib/supabase/response";
import { hashOpaque, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { ExtractionError, extractSupportingText } from "@/lib/files/extract";

export const runtime = "nodejs";

const leaseInput = z.object({
  versionId: z.string().uuid(),
  instanceId: z.string().uuid(),
  token: z.string().regex(/^[0-9a-f]{64}$/),
  fence: z.number().int().positive(),
  ownerEpoch: z.number().int().positive(),
});

export async function GET(_request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string; fileId: string }> }) {
  const { orgId, proposalId, fileId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  const { data: file } = await context.supabase.from("supporting_files").select("object_path,original_name,mime_type,state").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", fileId).maybeSingle();
  if (!file || file.state !== "ready") return privateJson({ error: "File unavailable." }, 404);
  const { data, error } = await context.supabase.storage.from("proposal-evidence").download(file.object_path);
  if (error || !data) return privateJson({ error: "Private file could not be downloaded." }, 404);
  const safeName = file.original_name.replace(/[\r\n"\\]/g, "_");
  return new Response(data, { status: 200, headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${safeName}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}

export async function PATCH(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string; fileId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId, fileId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  if (!z.string().uuid().safeParse(fileId).success) return privateJson({ error: "Invalid file reference." }, 400);
  const body = z.object({ include: z.boolean() }).and(leaseInput).safeParse(await request.json().catch(() => null));
  if (!body.success) return privateJson({ error: "Editing access is required to change whether a document is included." }, 400);
  const { error } = await context.supabase.rpc("set_supporting_file_inclusion", {
    p_org_id: orgId, p_file_id: fileId, p_proposal_id: proposalId, p_version_id: body.data.versionId,
    p_client_instance_id: body.data.instanceId, p_token_hash_hex: hashOpaque(body.data.token),
    p_fence: body.data.fence, p_owner_epoch: body.data.ownerEpoch, p_include: body.data.include,
  });
  if (error) return privateJson({ error: error.message?.includes("ready") ? "Only ready documents can be included in proposal generation." : "Editing access is required to change whether a document is included." }, error.code === "42501" ? 403 : 409);
  return privateJson({ include_in_generation: body.data.include });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string; fileId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId, fileId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  if (!z.string().uuid().safeParse(fileId).success) return privateJson({ error: "Invalid file reference." }, 400);
  const parsed = leaseInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return privateJson({ error: "Editing access is required to remove a supporting file." }, 400);
  const { data: file } = await context.supabase.from("supporting_files").select("object_path").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", fileId).maybeSingle();
  if (!file) return privateJson({ error: "File unavailable." }, 404);
  const { data: proposal } = await context.supabase.from("proposals").select("current_version_id").eq("org_id", orgId).eq("id", proposalId).maybeSingle();
  if (!proposal || proposal.current_version_id !== parsed.data.versionId) return privateJson({ error: "The file belongs to a different draft version." }, 409);
  const leaseArgs = { p_org_id: orgId, p_file_id: fileId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId, p_client_instance_id: parsed.data.instanceId, p_token_hash_hex: hashOpaque(parsed.data.token), p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch };
  const { error: markError } = await context.supabase.rpc("begin_supporting_file_removal", leaseArgs);
  if (markError) return privateJson({ error: "Editing access is required to remove a supporting file." }, 403);
  const folder = file.object_path.split("/").slice(0, -1).join("/");
  const objectName = file.object_path.split("/").at(-1) ?? "";
  const listed = folder ? await context.supabase.storage.from("proposal-evidence").list(folder, { limit: 100 }) : { data: [] };
  const exists = Boolean(listed.data?.some((item) => item.name === objectName));
  if (exists) {
    const { error: storageError } = await context.supabase.storage.from("proposal-evidence").remove([file.object_path]);
    if (storageError) return privateJson({ error: "The stored file could not be removed. Retry Remove." }, 502);
  }
  const { error } = await context.supabase.rpc("delete_supporting_file", leaseArgs);
  if (error) return privateJson({ error: "The file record could not be finalized after removal. Reload and retry." }, 409);
  return privateJson({ removed: true });
}
