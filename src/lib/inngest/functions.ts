import "server-only";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { createPrivilegedClient } from "@/lib/supabase/server";
import { CandidateValidationError, validateAndBuildCandidate, validateContext, type OperationKind } from "@/lib/ai/context";
import { ProviderFailure, createProposalProvider } from "@/lib/ai/provider";
import type { GenerationContext, NarrativeSectionKey } from "@/lib/ai/schema";
import { approvedPdfFilename } from "@/lib/proposals/document-name";
import { renderApprovedProposalPdf } from "@/lib/pdf/render-approved-proposal";
import { createProposalEmailProvider, DeliveryProviderFailure, type ProposalEmailProvider } from "@/lib/delivery/provider";
import { inngest } from "./client";
import { dispatchOutboxBatch, dispatchProposalDeliveryOutbox, reconcileGenerationOperations, reconcileProposalDeliveries } from "./outbox";

const generationEvent = z.object({ operationId: z.string().uuid() }).strict();
const pdfExportEvent = z.object({ operationId: z.string().uuid() }).strict();
const deliveryEvent = z.object({ operationId: z.string().uuid() }).strict();
export const dispatchProposalGeneration = inngest.createFunction(
  { id: "proposal-generation-dispatch", retries: 2, triggers: { cron: "* * * * *" } },
  async ({ step }) => {
    const reconciled = await step.run("reconcile expired generation claims", reconcileGenerationOperations);
    const dispatched = await step.run("dispatch transactional generation outbox", dispatchOutboxBatch);
    const deliveryReconciled = await step.run("reconcile proposal email delivery claims", reconcileProposalDeliveries);
    const deliveryDispatched = await step.run("dispatch transactional proposal email outbox", dispatchProposalDeliveryOutbox);
    return { generation: { ...reconciled, ...dispatched }, delivery: { reconciled: deliveryReconciled, ...deliveryDispatched } };
  },
);

export const runProposalGeneration = inngest.createFunction(
  { id: "proposal-generation-worker", retries: 2, triggers: { event: "proposal/generation.requested" } },
  async ({ event, step }) => {
    const parsedEvent = generationEvent.safeParse(event.data);
    if (!parsedEvent.success) return { state: "ignored_invalid_event" as const };
    const operationId = parsedEvent.data.operationId;
    const admin = createPrivilegedClient();
    const claim = await step.run("claim operation with DB fencing", async () => {
      const claimId = randomUUID();
      const { data, error } = await admin.rpc("claim_generation_operation", { p_operation_id: operationId, p_claim_id: claimId });
      if (error) throw new Error("Generation claim check failed.");
      return data?.[0] ?? null;
    });
    if (!claim) return { state: "already_claimed_or_stale" as const, operationId };
    const claimId = claim.claim_id;

    // Context stays in worker memory. It is never included in event payloads or durable step output.
    const { data: contextRow, error: contextError } = await admin.rpc("load_generation_context", { p_operation_id: operationId, p_claim_id: claimId });
    if (contextError) {
      await admin.rpc("finish_generation_operation", { p_operation_id: operationId, p_claim_id: claimId, p_outcome: "failed", p_document: null, p_gaps: [], p_warnings: [], p_model_id: "unavailable", p_input_tokens: 0, p_output_tokens: 0, p_estimate_micros: 0, p_error_code: "context_unavailable" });
      return { state: "failed_context_check" as const, operationId };
    }
    const op = contextRow as Record<string, unknown>;
    const providerMode = op.providerMode as "mock" | "anthropic";
    const kind = op.kind as OperationKind;
    const sectionKey = op.sectionKey as NarrativeSectionKey | undefined;
    let provider;
    try { provider = createProposalProvider(providerMode); }
    catch (error) {
      const failure = error instanceof ProviderFailure ? error : new ProviderFailure("Generation provider configuration is unavailable.", "definitive", "provider_not_configured");
      await admin.rpc("finish_generation_operation", { p_operation_id: operationId, p_claim_id: claimId, p_outcome: failure.outcome === "unknown" ? "unknown" : "failed", p_document: null, p_gaps: [], p_warnings: [], p_model_id: "unavailable", p_input_tokens: 0, p_output_tokens: 0, p_estimate_micros: 0, p_error_code: failure.code });
      return { state: failure.outcome === "unknown" ? "unknown" as const : "failed" as const, operationId };
    }

    // Provider invocation, schema checking, and DB settlement share one durable step.
    // The DB provider_started_at guard prevents an Inngest replay from issuing a second call.
    return step.run("generate and persist a separate candidate", async () => {
      const modelId = provider.mode === "mock" ? "mock-proposal-v1" : process.env.CLAUDE_MODEL_ID || "configured-claude-model";
      const { data: started, error: startError } = await admin.rpc("mark_generation_provider_started", { p_operation_id: operationId, p_claim_id: claimId, p_model_id: modelId });
      if (startError || !started) {
        const { error: unknownError } = await admin.rpc("finish_generation_operation", { p_operation_id: operationId, p_claim_id: claimId, p_outcome: "unknown", p_document: null, p_gaps: [], p_warnings: [], p_model_id: modelId, p_input_tokens: 0, p_output_tokens: 0, p_estimate_micros: 0, p_error_code: "provider_call_guard_denied" });
        if (unknownError) throw new Error("Generation outcome could not be saved.");
        return { state: "unknown" as const, operationId, reason: "provider_call_guard_denied" };
      }
      let result: Awaited<ReturnType<typeof provider.generate>> | undefined;
      try {
        const context = validateContext(op.context) as GenerationContext;
        result = await provider.generate({ context, kind, sectionKey, editorialInstruction: String(op.editorialInstruction ?? "") });
        const candidate = validateAndBuildCandidate(result.raw, context, { kind, sectionKey });
        const estimate = result.estimatedCostMicros.toString();
        const { data: finalState, error: finishError } = await admin.rpc("finish_generation_operation", {
          p_operation_id: operationId, p_claim_id: claimId, p_outcome: "succeeded",
          p_document: candidate.document, p_gaps: candidate.gaps, p_warnings: candidate.warnings,
          p_model_id: result.modelId, p_input_tokens: result.inputTokens, p_output_tokens: result.outputTokens,
          p_estimate_micros: estimate,
        });
        if (finishError) throw new Error("Candidate receipt could not be saved.");
        return { state: finalState === "pending" ? "candidate_ready" as const : String(finalState), operationId, provider: provider.mode, modelId: result.modelId, synthetic: result.synthetic, inputTokens: result.inputTokens, outputTokens: result.outputTokens };
      } catch (error) {
        const persistFailed = error instanceof Error && error.message === "Candidate receipt could not be saved.";
        const outcome = error instanceof ProviderFailure ? error.outcome : persistFailed ? "unknown" : "definitive";
        const code = error instanceof ProviderFailure ? error.code : error instanceof CandidateValidationError ? error.code : persistFailed ? "candidate_receipt_unconfirmed" : "generation_step_failed";
        console.error("generation_step_failed", { operationId, code, name: error instanceof Error ? error.name : "unknown" });
        const billed = Boolean(result) && provider.mode === "anthropic";
        const { error: finishError } = await admin.rpc("finish_generation_operation", {
          p_operation_id: operationId, p_claim_id: claimId, p_outcome: outcome === "unknown" ? "unknown" : "failed",
          p_document: null, p_gaps: [], p_warnings: [],
          p_model_id: result?.modelId ?? modelId,
          p_input_tokens: billed ? result?.inputTokens ?? 0 : 0,
          p_output_tokens: billed ? result?.outputTokens ?? 0 : 0,
          p_estimate_micros: billed ? result?.estimatedCostMicros.toString() ?? "0" : "0",
          p_error_code: code,
        });
        if (finishError) throw new Error("Generation outcome could not be saved.");
        return { state: outcome === "unknown" ? "unknown" as const : "failed" as const, operationId, errorCode: code };
      }
    });
  },
);

export const runProposalPdfExport = inngest.createFunction(
  { id: "proposal-approved-pdf-export-worker", retries: 2, triggers: { event: "proposal/pdf-export.requested" } },
  async ({ event, step }) => {
    const parsedEvent = pdfExportEvent.safeParse(event.data);
    if (!parsedEvent.success) return { state: "ignored_invalid_event" as const };
    const operationId = parsedEvent.data.operationId;
    const admin = createPrivilegedClient();
    const claim = await step.run("claim approved export with database fencing", async () => {
      const claimId = randomUUID();
      const { data, error } = await admin.rpc("claim_generation_operation", { p_operation_id: operationId, p_claim_id: claimId });
      if (error) throw new Error("Approved PDF export claim failed.");
      return data?.[0] ?? null;
    });
    if (!claim) return { state: "already_claimed_or_stale" as const, operationId };
    // Frozen content stays in worker memory, never in a durable step result.
    return step.run("render and store immutable approved PDF", () => runClaimedProposalPdfExport(admin, operationId, claim.claim_id));
  },
);

export const runProposalEmailDelivery = inngest.createFunction(
  { id: "proposal-approved-email-delivery-worker", retries: 0, triggers: { event: "proposal/delivery.email.requested" } },
  async ({ event }) => {
    const parsedEvent = deliveryEvent.safeParse(event.data);
    if (!parsedEvent.success) return { state: "ignored_invalid_event" as const };
    const admin = createPrivilegedClient();
    const claimId = randomUUID();
    const { data, error } = await admin.rpc("claim_proposal_email_delivery", { p_operation_id: parsedEvent.data.operationId, p_claim_id: claimId });
    if (error || !data || typeof data !== "object" || Array.isArray(data)) return { state: "claim_unavailable" as const, operationId: parsedEvent.data.operationId };
    const op = data as Record<string, unknown>;
    if (op.state !== "claimed") return { state: String(op.state ?? "stale"), operationId: parsedEvent.data.operationId };
    return runClaimedProposalEmailDelivery(admin, parsedEvent.data.operationId, claimId, op);
  },
);

type DeliveryAdmin = ReturnType<typeof createPrivilegedClient>;
export async function runClaimedProposalEmailDelivery(admin: DeliveryAdmin, operationId: string, claimId: string, op: Record<string, unknown>, providerOverride?: ProposalEmailProvider) {
  const storagePath = typeof op.storagePath === "string" ? op.storagePath : "";
  const pdfSha256 = typeof op.pdfSha256 === "string" ? op.pdfSha256 : "";
  const byteSize = typeof op.byteSize === "number" ? op.byteSize : 0;
  const error = async (code: string, retryable: boolean) => {
    const { data } = await admin.rpc("finish_proposal_email_delivery", {
      p_operation_id: operationId, p_claim_id: claimId, p_outcome: "failed", p_provider_message_id: null,
      p_error_code: code, p_retryable: retryable,
    });
    return { state: String(data ?? "failed"), operationId, errorCode: code };
  };
  if (!storagePath || !/^[0-9a-f]{64}$/.test(pdfSha256) || !Number.isInteger(byteSize) || byteSize < 1 || byteSize > 20 * 1024 * 1024) return error("approved_artifact_metadata_invalid", true);
  const stored = await admin.storage.from("proposal-artifacts").download(storagePath);
  if (stored.error) return error("approved_artifact_unavailable", true);
  const pdfBytes = Buffer.from(await stored.data.arrayBuffer());
  const digest = createHash("sha256").update(pdfBytes).digest("hex");
  if (pdfBytes.byteLength !== byteSize || digest !== pdfSha256 || pdfBytes.subarray(0, 5).toString("ascii") !== "%PDF-") return error("approved_artifact_integrity_failed", false);
  let provider: ProposalEmailProvider;
  try {
    provider = providerOverride ?? createProposalEmailProvider(String(op.providerMode ?? ""));
  } catch (caught) {
    const failure = caught instanceof DeliveryProviderFailure ? caught : new DeliveryProviderFailure("definitive", "email_provider_unavailable");
    return error(failure.code, true);
  }
  const { data: started, error: startError } = await admin.rpc("mark_proposal_email_provider_started", { p_operation_id: operationId, p_claim_id: claimId });
  if (startError || started !== true) return { state: "provider_start_guard_denied" as const, operationId };
  try {
    const receipt = await provider.send({
      operationId, recipient: String(op.recipient ?? ""), subject: String(op.subject ?? ""), body: String(op.body ?? ""),
      pdfBytes, pdfSha256, filename: approvedPdfFilename(op),
    });
    const { data: finished, error: finishError } = await admin.rpc("finish_proposal_email_delivery", {
      p_operation_id: operationId, p_claim_id: claimId, p_outcome: "accepted", p_provider_message_id: receipt.providerMessageId,
      p_error_code: null, p_retryable: false,
    });
    if (finishError) return { state: "unknown" as const, operationId, errorCode: "provider_receipt_not_persisted" };
    return { state: String(finished ?? "unknown"), operationId, provider: receipt.providerMode, synthetic: receipt.synthetic };
  } catch (caught) {
    const failure = caught instanceof DeliveryProviderFailure ? caught : new DeliveryProviderFailure("unknown", "provider_outcome_unknown");
    const { data: settled, error: finishError } = await admin.rpc("finish_proposal_email_delivery", {
      p_operation_id: operationId, p_claim_id: claimId, p_outcome: failure.outcome === "unknown" ? "unknown" : "failed",
      p_provider_message_id: null, p_error_code: failure.code, p_retryable: false,
    });
    return { state: finishError ? "unknown" as const : String(settled ?? "unknown"), operationId, errorCode: failure.code };
  }
}

type PdfExportAdmin = ReturnType<typeof createPrivilegedClient>;
type PdfExportHooks = { afterVerifiedUpload?: (details: { operationId: string; storagePath: string; pdfSha256: string; byteSize: number }) => void | Promise<void> };

/** Test-only interruption is an injected local worker dependency, not an env flag or HTTP control. */
export class PdfExportWorkerInterrupted extends Error {
  constructor() { super("PDF export worker interrupted after verified upload."); this.name = "PdfExportWorkerInterrupted"; }
}

export async function runClaimedProposalPdfExport(admin: PdfExportAdmin, operationId: string, claimId: string, hooks: PdfExportHooks = {}) {
  // No proposal content or Storage path is emitted in the returned durable step result.
  const { data: context, error: contextError } = await admin.rpc("load_approved_pdf_export_context", { p_operation_id: operationId, p_claim_id: claimId });
  if (contextError || !context || typeof context !== "object" || Array.isArray(context)) {
    await admin.rpc("finish_proposal_pdf_export", { p_operation_id: operationId, p_claim_id: claimId, p_outcome: "failed", p_error_code: "approved_snapshot_unavailable", p_retryable: false });
    return { state: "failed_context_check" as const, operationId };
  }
  const metadata = context as Record<string, unknown>;
  if (metadata.stale === true) return { state: "stale" as const, operationId };
  try {
    const pdf = await renderApprovedProposalPdf(metadata.snapshot, String(metadata.approvedContentHash ?? ""), {
      approvedAt: String(metadata.approvedAt ?? ""), approvedBy: String(metadata.approvedBy ?? ""),
    });
    const digest = createHash("sha256").update(pdf).digest("hex");
    const { data: reservation, error: reserveError } = await admin.rpc("reserve_proposal_pdf_artifact", {
      p_operation_id: operationId, p_claim_id: claimId, p_pdf_sha256_hex: digest, p_byte_size: pdf.byteLength,
    });
    if (reserveError || !reservation || typeof reservation !== "object" || Array.isArray(reservation)) throw new PdfExportFailure("artifact_reservation_failed", false);
    const artifact = reservation as Record<string, unknown>;
    const storagePath = String(artifact.storagePath ?? "");
    if (!storagePath || !/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[a-f0-9]{64}\/pdfkit-0\.21\.0\+template-[12]\.pdf$/.test(storagePath)) throw new PdfExportFailure("artifact_path_invalid", false);

    const bucket = admin.storage.from("proposal-artifacts");
    let stored = await bucket.download(storagePath);
    if (stored.error) {
      const uploaded = await bucket.upload(storagePath, pdf, { contentType: "application/pdf", cacheControl: "private, no-store", upsert: false });
      if (uploaded.error) {
        // A concurrent/replayed worker may have won the deterministic object path.
        stored = await bucket.download(storagePath);
        if (stored.error) throw new PdfExportFailure("private_storage_unavailable", true);
      } else {
        stored = await bucket.download(storagePath);
        if (stored.error) throw new PdfExportFailure("private_storage_unavailable", true);
      }
    }
    const storedBytes = Buffer.from(await stored.data.arrayBuffer());
    const storedHash = createHash("sha256").update(storedBytes).digest("hex");
    if (storedBytes.byteLength !== pdf.byteLength || storedHash !== digest) throw new PdfExportFailure("stored_pdf_integrity_mismatch", false);
    await hooks.afterVerifiedUpload?.({ operationId, storagePath, pdfSha256: digest, byteSize: pdf.byteLength });
    const { data: finalState, error: finishError } = await admin.rpc("finish_proposal_pdf_export", {
      p_operation_id: operationId, p_claim_id: claimId, p_outcome: "ready", p_error_code: null, p_retryable: false,
    });
    if (finishError) throw new PdfExportFailure("pdf_receipt_unavailable", true);
    return { state: finalState ?? "ready", operationId, artifactId: String(artifact.artifactId ?? ""), pdfSha256: digest, byteSize: pdf.byteLength };
  } catch (error) {
    if (error instanceof PdfExportWorkerInterrupted) throw error;
    const failure = error instanceof PdfExportFailure ? error : new PdfExportFailure("pdf_render_or_storage_failed", false);
    const { data: settled } = await admin.rpc("finish_proposal_pdf_export", {
      p_operation_id: operationId, p_claim_id: claimId, p_outcome: failure.retryable ? "unknown" : "failed",
      p_error_code: failure.code, p_retryable: failure.retryable,
    });
    return { state: settled ?? (failure.retryable ? "unknown" : "failed"), operationId, errorCode: failure.code };
  }
}

class PdfExportFailure extends Error {
  constructor(readonly code: string, readonly retryable: boolean) { super(code); }
}

export const proposalGenerationFunctions = [runProposalGeneration, runProposalPdfExport, runProposalEmailDelivery, dispatchProposalGeneration];
