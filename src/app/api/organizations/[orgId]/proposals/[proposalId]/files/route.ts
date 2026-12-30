import { createHash } from "node:crypto";
import { z } from "zod";
import { privateJson } from "@/lib/supabase/response";
import { hashOpaque, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const MAX_BYTES = 10 * 1024 * 1024;
const MIME_BY_EXTENSION: Record<string, string> = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", txt: "text/plain", md: "text/markdown", markdown: "text/markdown" };
export async function GET(_request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  const { orgId, proposalId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const { data, error } = await context.supabase.from("supporting_files").select("id,original_name,mime_type,byte_size,state,extraction_error,created_at").eq("org_id", orgId).eq("proposal_id", proposalId).order("created_at");
  if (error) return privateJson({ error: "Supporting files could not be loaded." }, 500);
  return privateJson({ files: data ?? [] });
}
function zipInfo(bytes: Buffer) {
  let eocd = -1; for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Invalid DOCX archive.");
  const count = bytes.readUInt16LE(eocd + 10); const size = bytes.readUInt32LE(eocd + 12); let offset = bytes.readUInt32LE(eocd + 16);
  if (count > 4000 || size > bytes.length || offset + size > eocd) throw new Error("DOCX archive limits exceeded.");
  let expanded = 0; let hasDocument = false;
  for (let n = 0; n < count; n++) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) throw new Error("Invalid DOCX archive entry.");
    const unpacked = bytes.readUInt32LE(offset + 24); const nameLength = bytes.readUInt16LE(offset + 28); const extraLength = bytes.readUInt16LE(offset + 30); const commentLength = bytes.readUInt16LE(offset + 32);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (name.includes("..") || name.startsWith("/") || name.includes("\\")) throw new Error("DOCX archive contains an unsafe path.");
    if (name === "word/document.xml") hasDocument = true; expanded += unpacked;
    if (expanded > 20 * 1024 * 1024) throw new Error("DOCX expands beyond the safe extraction limit.");
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (!hasDocument) throw new Error("DOCX document content was not found.");
}
async function extractText(bytes: Buffer, mime: string) {
  if (mime === "text/plain" || mime === "text/markdown") {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) throw new Error("Text file contains binary data.");
    return text.slice(0, 262144);
  }
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
    zipInfo(bytes);
    const mammoth = await import("mammoth"); const result = await mammoth.extractRawText({ buffer: bytes });
    if (result.messages.some((item) => item.type === "error")) throw new Error("DOCX text extraction failed.");
    return result.value.slice(0, 262144);
  }
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  const pages: string[] = [];
  for (let pageNo = 1; pageNo <= Math.min(document.numPages, 25); pageNo++) {
    const page = await document.getPage(pageNo); const content = await page.getTextContent();
    pages.push(content.items.map((item) => "str" in item ? item.str : "").join(" "));
    if (pages.join("\n").length >= 262144) break;
  }
  return pages.join("\n").slice(0, 262144);
}

const metadata = z.object({ versionId: z.string().uuid(), instanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/), fence: z.coerce.number().int().positive(), ownerEpoch: z.coerce.number().int().positive() });
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  let form: FormData; try { form = await request.formData(); } catch { return privateJson({ error: "Upload form could not be read." }, 400); }
  const file = form.get("file"); const checked = metadata.safeParse({ versionId: form.get("versionId"), instanceId: form.get("instanceId"), token: form.get("token"), fence: form.get("fence"), ownerEpoch: form.get("ownerEpoch") });
  if (!(file instanceof File) || !checked.success || file.size < 1 || file.size > MAX_BYTES) return privateJson({ error: "Choose one file smaller than 10 MB and keep the current edit session." }, 400);
  const originalName = file.name.split(/[\\/]/).at(-1) ?? ""; const extension = originalName.split(".").at(-1)?.toLowerCase() ?? ""; const mimeType = MIME_BY_EXTENSION[extension];
  if (!mimeType || file.type && file.type !== mimeType) return privateJson({ error: "Only PDF, DOCX, TXT and Markdown files are accepted." }, 415);
  const bytes = Buffer.from(await file.arrayBuffer());
  const validMagic = mimeType === "application/pdf" ? bytes.subarray(0, 5).toString() === "%PDF-" : mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ? bytes.subarray(0, 4).equals(Buffer.from([0x50,0x4b,0x03,0x04])) : !bytes.includes(0);
  if (!validMagic) return privateJson({ error: "File content does not match its extension." }, 415);
  const sha256 = createHash("sha256").update(bytes).digest("hex"); const info = checked.data;
  const { data: reserved, error: reserveError } = await context.supabase.rpc("reserve_supporting_file", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: info.versionId, p_client_instance_id: info.instanceId, p_token_hash_hex: hashOpaque(info.token), p_fence: info.fence, p_owner_epoch: info.ownerEpoch, p_original_name: originalName.slice(0,255), p_mime_type: mimeType, p_byte_size: bytes.length, p_sha256_hex: sha256 });
  const row = reserved?.[0]; if (reserveError || !row) return privateJson({ error: "Upload requires the assigned owner's current, unexpired lease." }, 403);
  const upload = await context.supabase.storage.from("proposal-evidence").upload(row.object_path, bytes, { contentType: mimeType, cacheControl: "0", upsert: false });
  if (upload.error) { await context.supabase.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: row.file_id, p_state: "failed", p_extracted_text: null, p_error: "Private upload failed. Remove this record and retry." }); return privateJson({ error: "Private upload failed. The file record is retained for cleanup; retry with a new upload after removing it." }, 502); }
  try {
    const extracted = await extractText(bytes, mimeType);
    const { error } = await context.supabase.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: row.file_id, p_state: "ready", p_extracted_text: extracted, p_error: null });
    if (error) throw new Error("File record could not be finalized.");
  } catch {
    const removal = await context.supabase.storage.from("proposal-evidence").remove([row.object_path]);
    if (!removal.error) await context.supabase.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: row.file_id, p_state: "failed", p_extracted_text: null, p_error: "Text extraction failed; upload was removed." });
    return privateJson({ error: removal.error ? "File extraction failed and storage cleanup is pending. Keep the record until cleanup is retried." : "File extraction failed. The file was removed; check the record and retry." }, 422);
  }
  return privateJson({ fileId: row.file_id, name: originalName, extractedBytes: Math.min(bytes.length, 262144) }, 201);
}
