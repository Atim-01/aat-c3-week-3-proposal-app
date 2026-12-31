import { createHash } from "node:crypto";
import { z } from "zod";
import { createPrivilegedClient } from "@/lib/supabase/server";
import { privateJson } from "@/lib/supabase/response";
import { verifiedWorkspace } from "@/lib/proposals/server";

export const runtime = "nodejs";
export async function GET(_request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string; artifactId: string }> }) {
  const { orgId, proposalId, artifactId } = await params;
  if (!z.string().uuid().safeParse(artifactId).success) return privateJson({ error: "PDF unavailable." }, 404);
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const { data, error } = await workspace.supabase.rpc("authorize_proposal_pdf_download", { p_org_id: orgId, p_artifact_id: artifactId });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) return privateJson({ error: "PDF unavailable." }, 404);
  const meta = data as Record<string, unknown>;
  if (meta.proposalId !== proposalId || typeof meta.storagePath !== "string" || typeof meta.pdfSha256 !== "string" || typeof meta.byteSize !== "number") return privateJson({ error: "PDF unavailable." }, 404);
  const admin = createPrivilegedClient();
  const file = await admin.storage.from("proposal-artifacts").download(meta.storagePath);
  if (file.error) return privateJson({ error: "The approved PDF artifact is unavailable." }, 503);
  const bytes = Buffer.from(await file.data.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (bytes.byteLength !== meta.byteSize || digest !== meta.pdfSha256 || bytes.subarray(0, 5).toString("ascii") !== "%PDF-") return privateJson({ error: "The stored PDF failed integrity verification." }, 503);
  const { data: recorded, error: recordError } = await workspace.supabase.rpc("record_proposal_pdf_download", { p_org_id: orgId, p_artifact_id: artifactId, p_pdf_sha256_hex: digest, p_byte_size: bytes.byteLength });
  if (recordError || recorded !== true) return privateJson({ error: "PDF authorization changed before download." }, 403);
  const title = typeof meta.title === "string" ? meta.title : "proposal";
  const safeName = title.normalize("NFKD").replace(/[^\p{L}\p{N} ._-]+/gu, "").replace(/\s+/g, " ").trim().slice(0, 100) || "proposal";
  const filename = `${safeName}-v${Number(meta.versionNo) || 1}-approved.pdf`;
  return new Response(bytes, { headers: {
    "Content-Type": "application/pdf", "Content-Length": String(bytes.byteLength),
    "Content-Disposition": `attachment; filename="proposal-approved.pdf"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "Cache-Control": "private, no-store, max-age=0", "Pragma": "no-cache", "X-Content-Type-Options": "nosniff", "Vary": "Cookie",
  } });
}
