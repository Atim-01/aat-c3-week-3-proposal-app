import { createHash } from "node:crypto";
import { z } from "zod";
import { privateJson } from "@/lib/supabase/response";
import { hashOpaque, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { contentMatchesMime, ExtractionError, extractSupportingText } from "@/lib/files/extract";
import { browserTypeAllowed, MAX_SUPPORTING_FILE_BYTES, mimeForFileName } from "@/lib/files/limits";
import { SUPPORTING_FILE_LIST_COLUMNS, withStorageFlags, type SupportingFileRecord } from "@/lib/files/records";

export const runtime = "nodejs";

const metadata = z.object({
  versionId: z.string().uuid(),
  instanceId: z.string().uuid(),
  token: z.string().regex(/^[0-9a-f]{64}$/),
  fence: z.coerce.number().int().positive(),
  ownerEpoch: z.coerce.number().int().positive(),
});

export async function GET(_request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  const { data: proposal } = await context.supabase.from("proposals").select("current_version_id").eq("org_id", orgId).eq("id", proposalId).maybeSingle();
  const versionId = proposal?.current_version_id ?? null;
  if (!versionId) return privateJson({ error: "Supporting files could not be loaded." }, 404);
  const { data, error } = await context.supabase.from("supporting_files").select(SUPPORTING_FILE_LIST_COLUMNS).eq("org_id", orgId).eq("proposal_id", proposalId).eq("version_id", versionId).order("created_at");
  if (error) return privateJson({ error: "Supporting files could not be loaded." }, 500);
  return privateJson({ files: await withStorageFlags(context.supabase, (data ?? []) as SupportingFileRecord[]) });
}

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  let form: FormData;
  try { form = await request.formData(); } catch { return privateJson({ error: "Upload form could not be read." }, 400); }
  const file = form.get("file");
  const checked = metadata.safeParse({ versionId: form.get("versionId"), instanceId: form.get("instanceId"), token: form.get("token"), fence: form.get("fence"), ownerEpoch: form.get("ownerEpoch") });
  if (!(file instanceof File) || !checked.success) return privateJson({ error: "Editing access is required to upload a PDF, DOCX, TXT or Markdown file." }, 400);
  if (file.size < 1) return privateJson({ error: "Choose a file that contains data.", code: "empty" }, 400);
  if (file.size > MAX_SUPPORTING_FILE_BYTES) return privateJson({ error: "File exceeds 10 MB.", code: "size" }, 400);
  const originalName = file.name.split(/[\\/]/).at(-1) ?? "";
  const mimeType = mimeForFileName(originalName);
  if (!mimeType || !browserTypeAllowed(mimeType, file.type)) return privateJson({ error: "Unsupported file format.", code: "format" }, 415);
  const bytes = Buffer.from(await file.arrayBuffer());
  if (!contentMatchesMime(bytes, mimeType)) return privateJson({ error: "Unsupported file format.", code: "format" }, 415);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const info = checked.data;
  const { data: reserved, error: reserveError } = await context.supabase.rpc("reserve_supporting_file", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: info.versionId, p_client_instance_id: info.instanceId,
    p_token_hash_hex: hashOpaque(info.token), p_fence: info.fence, p_owner_epoch: info.ownerEpoch,
    p_original_name: originalName.slice(0, 255), p_mime_type: mimeType, p_byte_size: bytes.length, p_sha256_hex: sha256,
  });
  const row = reserved?.[0];
  if (reserveError || !row) {
    if (reserveError?.message?.includes("duplicate supporting file") || reserveError?.code === "23505") {
      return privateJson({ error: "Duplicate file.", code: "duplicate" }, 409);
    }
    if (reserveError?.message?.includes("maximum supporting file count")) {
      return privateJson({ error: "Maximum five attachments reached.", code: "limit" }, 409);
    }
    return privateJson({ error: "Editing access is required to upload supporting files." }, 403);
  }
  const upload = await context.supabase.storage.from("proposal-evidence").upload(row.object_path, bytes, { contentType: mimeType, cacheControl: "0", upsert: false });
  if (upload.error) {
    await context.supabase.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: row.file_id, p_state: "failed", p_extracted_text: null, p_error: "Private upload failed. Remove this record and retry." });
    return privateJson({ error: "The file could not be stored. Remove the failed record and try again.", fileId: row.file_id }, 502);
  }
  try {
    const extracted = await extractSupportingText(bytes, mimeType);
    const { error } = await context.supabase.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: row.file_id, p_state: "ready", p_extracted_text: extracted, p_error: null });
    if (error) throw new ExtractionError("The file was stored, but extraction could not be saved. Retry extraction.");
    return privateJson({ fileId: row.file_id, name: originalName, state: "ready", include_in_generation: true }, 201);
  } catch (error) {
    const reason = error instanceof ExtractionError ? error.message : "This file could not be read. Upload a valid PDF, DOCX, TXT or Markdown document.";
    await context.supabase.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: row.file_id, p_state: "failed", p_extracted_text: null, p_error: reason.slice(0, 300) });
    return privateJson({ error: reason, fileId: row.file_id, state: "failed" }, 422);
  }
}
