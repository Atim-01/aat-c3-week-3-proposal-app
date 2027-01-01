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

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string; fileId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId, fileId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  if (!z.string().uuid().safeParse(fileId).success) return privateJson({ error: "Invalid file reference." }, 400);
  const parsed = leaseInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return privateJson({ error: "Editing access is required to retry extraction." }, 400);
  const { data, error } = await context.supabase.rpc("begin_supporting_file_retry", {
    p_org_id: orgId, p_file_id: fileId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId,
    p_client_instance_id: parsed.data.instanceId, p_token_hash_hex: hashOpaque(parsed.data.token),
    p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch,
  });
  const row = data?.[0];
  if (error || !row) return privateJson({ error: error?.message?.includes("stored object") ? "The stored file is no longer available. Remove this record and upload the document again." : "Editing access is required to retry extraction." }, error?.message?.includes("stored object") ? 409 : 403);
  const download = await context.supabase.storage.from("proposal-evidence").download(row.object_path);
  if (download.error || !download.data) {
    await context.supabase.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: fileId, p_state: "failed", p_extracted_text: null, p_error: "The stored file is no longer available. Remove this record and upload the document again." });
    return privateJson({ error: "The stored file is no longer available. Remove this record and upload the document again." }, 409);
  }
  try {
    const extracted = await extractSupportingText(Buffer.from(await download.data.arrayBuffer()), row.mime_type);
    const finalized = await context.supabase.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: fileId, p_state: "ready", p_extracted_text: extracted, p_error: null });
    if (finalized.error) throw new ExtractionError("Extraction retry could not be saved. Try again.");
    return privateJson({ fileId, state: "ready", include_in_generation: true });
  } catch (retryError) {
    const reason = retryError instanceof ExtractionError ? retryError.message : "This file could not be read. Upload a valid PDF, DOCX, TXT or Markdown document.";
    await context.supabase.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: fileId, p_state: "failed", p_extracted_text: null, p_error: reason.slice(0, 300) });
    return privateJson({ error: reason, fileId, state: "failed" }, 422);
  }
}
