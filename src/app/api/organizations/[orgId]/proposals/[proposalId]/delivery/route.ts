import { z } from "zod";
import { verifyPrivateApprovedArtifact } from "@/lib/delivery/artifact";
import { proposalEmailDispatchMode } from "@/lib/delivery/config";
import { dispatchProposalDeliveryOutbox } from "@/lib/inngest/outbox";
import { approvedPdfFilename } from "@/lib/proposals/document-name";
import { createPrivilegedClient } from "@/lib/supabase/server";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

export const runtime = "nodejs";
const base = z.object({ versionId: z.string().uuid(), artifactId: z.string().uuid() }).strict();
const emailRequest = base.extend({ requestKey: z.string().uuid(), confirmed: z.literal(true) }).strict();
const externalRequest = base.extend({
  requestKey: z.string().uuid(), method: z.enum(["existing_email", "secure_portal", "in_person", "paper", "other"]),
  reportedAt: z.string().datetime({ offset: true }), reason: z.string().trim().min(8).max(500),
  note: z.string().max(1000).optional().default(""), confirmed: z.literal(true),
}).strict();

type Workspace = Extract<Awaited<ReturnType<typeof verifiedWorkspace>>, { supabase: unknown }>;
async function preview(workspace: Workspace, orgId: string, proposalId: string, versionId: string, artifactId: string) {
  const { data, error } = await workspace.supabase.rpc("get_proposal_delivery_preview", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: versionId, p_artifact_id: artifactId,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) return null;
  return data as Record<string, unknown>;
}

function artifactInfo(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.storagePath !== "string" || typeof row.pdfSha256 !== "string" || typeof row.byteSize !== "number") return null;
  return { id: row.id, storagePath: row.storagePath, pdfSha256: row.pdfSha256, byteSize: row.byteSize };
}

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const query = new URL(request.url).searchParams;
  const input = base.safeParse({ versionId: query.get("versionId"), artifactId: query.get("artifactId") });
  if (!input.success) return privateJson({ error: "Delivery status is unavailable." }, 400);
  const data = await preview(workspace, orgId, proposalId, input.data.versionId, input.data.artifactId);
  if (!data) return privateJson({ error: "Delivery status is unavailable." }, 404);
  // Internal storage details stay on the server.
  const artifact = artifactInfo(data.artifact);
  const { data: history, error: historyError } = await workspace.supabase.rpc("list_proposal_delivery_history", { p_org_id: orgId, p_proposal_id: proposalId, p_limit: 50 });
  return privateJson({ ...data, artifact: artifact && { id: artifact.id, byteSize: artifact.byteSize }, filename: approvedPdfFilename(data), emailMode: proposalEmailDispatchMode() ?? "disabled", history: historyError ? [] : history });
}

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const input = emailRequest.safeParse(await readJson(request).catch(() => null));
  if (!input.success) return privateJson({ error: "Email intent is invalid." }, 400);
  const providerMode = proposalEmailDispatchMode();
  if (!providerMode) return privateJson({ error: "Email delivery is disabled. No email was sent." }, 503);
  const current = await preview(workspace, orgId, proposalId, input.data.versionId, input.data.artifactId);
  const artifact = artifactInfo(current?.artifact);
  if (!current || current.current !== true || !["approved", "released"].includes(String(current.proposalStatus)) || current.emailAvailable !== true || !artifact || artifact.id !== input.data.artifactId) {
    return privateJson({ error: "Only the current approved proposal with a client email address can be sent." }, 409);
  }
  const admin = createPrivilegedClient();
  if (!await verifyPrivateApprovedArtifact(admin, artifact.storagePath, artifact.pdfSha256, artifact.byteSize)) return privateJson({ error: "The approved PDF could not be verified. Nothing was sent or recorded." }, 503);
  const { data, error } = await admin.rpc("create_proposal_email_delivery_intent", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: input.data.versionId, p_artifact_id: artifact.id,
    p_actor_id: workspace.user.id, p_pdf_sha256_hex: artifact.pdfSha256, p_byte_size: artifact.byteSize,
    p_request_key: input.data.requestKey, p_provider_mode: providerMode,
  });
  if (error) return privateJson({ error: error.code === "23505" ? "This version has already been sent or recorded as delivered." : "The email could not be prepared. No email was sent." }, 409);
  try { await dispatchProposalDeliveryOutbox(); } catch { /* The scheduled outbox dispatcher retries; the email stays queued. */ }
  return privateJson(data, 202);
}

export async function PUT(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const input = externalRequest.safeParse(await readJson(request).catch(() => null));
  if (!input.success) return privateJson({ error: "External delivery record is invalid." }, 400);
  const current = await preview(workspace, orgId, proposalId, input.data.versionId, input.data.artifactId);
  const artifact = artifactInfo(current?.artifact);
  if (!current || current.current !== true || !["approved", "released"].includes(String(current.proposalStatus)) || !artifact || artifact.id !== input.data.artifactId) {
    return privateJson({ error: "Only the exact current approved PDF can be recorded as released." }, 409);
  }
  const admin = createPrivilegedClient();
  if (!await verifyPrivateApprovedArtifact(admin, artifact.storagePath, artifact.pdfSha256, artifact.byteSize)) return privateJson({ error: "The approved PDF could not be verified. Nothing was sent or recorded." }, 503);
  const { data, error } = await admin.rpc("record_external_proposal_delivery_verified", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: input.data.versionId, p_artifact_id: artifact.id,
    p_actor_id: workspace.user.id, p_pdf_sha256_hex: artifact.pdfSha256, p_byte_size: artifact.byteSize,
    p_request_key: input.data.requestKey, p_method: input.data.method, p_reported_at: new Date(input.data.reportedAt).toISOString(),
    p_reason: input.data.reason, p_note: input.data.note, p_confirmed: input.data.confirmed,
  });
  if (error) return privateJson({ error: error.code === "23505" ? "This version has already been sent or recorded as delivered." : "The delivery could not be recorded." }, 409);
  return privateJson(data);
}
