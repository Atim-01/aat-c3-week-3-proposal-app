import { z } from "zod";
import { privateJson } from "@/lib/supabase/response";
import { hashOpaque, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
export async function GET(_request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string; fileId: string }> }) {
  const { orgId, proposalId, fileId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const { data: file } = await context.supabase.from("supporting_files").select("object_path,original_name,mime_type,state").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", fileId).maybeSingle();
  if (!file || file.state !== "ready") return privateJson({ error: "File unavailable." }, 404);
  const { data, error } = await context.supabase.storage.from("proposal-evidence").download(file.object_path);
  if (error || !data) return privateJson({ error: "Private file could not be downloaded." }, 404);
  const safeName = file.original_name.replace(/[\r\n"\\]/g, "_");
  return new Response(data, { status: 200, headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${safeName}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
}
export async function DELETE(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string; fileId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId, fileId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  if (!z.string().uuid().safeParse(fileId).success) return privateJson({ error: "Invalid file reference." }, 400);
  const leaseInput = z.object({ versionId: z.string().uuid(), instanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/), fence: z.number().int().positive(), ownerEpoch: z.number().int().positive() }).safeParse(await request.json().catch(() => null));
  if (!leaseInput.success) return privateJson({ error: "A current editing lease is required to remove a file." }, 400);
  const { data: file } = await context.supabase.from("supporting_files").select("object_path").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", fileId).maybeSingle();
  if (!file) return privateJson({ error: "File unavailable." }, 404);
  const { data: proposal } = await context.supabase.from("proposals").select("current_version_id").eq("org_id", orgId).eq("id", proposalId).maybeSingle();
  if (!proposal || proposal.current_version_id !== leaseInput.data.versionId) return privateJson({ error: "The file belongs to a different draft version." }, 409);
  const leaseArgs = { p_org_id: orgId, p_file_id: fileId, p_proposal_id: proposalId, p_version_id: leaseInput.data.versionId, p_client_instance_id: leaseInput.data.instanceId, p_token_hash_hex: hashOpaque(leaseInput.data.token), p_fence: leaseInput.data.fence, p_owner_epoch: leaseInput.data.ownerEpoch };
  const { error: markError } = await context.supabase.rpc("begin_supporting_file_removal", leaseArgs);
  if (markError) return privateJson({ error: "File removal requires your current, unexpired edit lease." }, 403);
  const { error: storageError } = await context.supabase.storage.from("proposal-evidence").remove([file.object_path]);
  if (storageError) return privateJson({ error: "Private file removal failed; its record was kept so cleanup can be retried." }, 502);
  const { error } = await context.supabase.rpc("delete_supporting_file", leaseArgs);
  if (error) return privateJson({ error: "The file was removed from storage, but its record could not be finalized. Reload or contact a workspace owner." }, 409);
  return privateJson({ removed: true });
}
