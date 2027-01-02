export type GenerationOperationView = {
  id: string;
  kind: string;
  status: string;
  last_error_code: string | null;
  candidate_id?: string | null;
  provider_started_at?: string | null;
};

export type GenerationCandidateView = {
  id: string;
  kind: string;
  state: string;
  evidence_sources?: { id: string; name: string }[] | null;
};

export type IntakeGenerationPhase = "idle" | "loading" | "success" | "failure";

export const GENERATION_STAGES = [
  "Validating proposal information",
  "Preparing supporting documents",
  "Generating proposal sections",
  "Validating generated proposal",
] as const;

export type GenerationStage = (typeof GENERATION_STAGES)[number];

const BUSY_STATUSES = new Set(["queued", "running"]);

export function isGenerationBusy(status: string | undefined): boolean {
  return Boolean(status && BUSY_STATUSES.has(status));
}

export function generationProgressMessage(status: string | undefined): string {
  if (status === "queued") return "Preparing your client requirements";
  if (status === "running") return "Generating your proposal";
  if (status === "unknown") return "Confirming the generation result";
  return "Generating your proposal";
}

const UNCHANGED = "Saved intake was not changed.";

export function generationFailureMessage(operation: GenerationOperationView | undefined): string {
  const code = operation?.last_error_code ?? "";
  if (operation?.status === "unknown") {
    if (code === "usage_exceeded_reserved_budget") return `Claude used more than the reserved generation budget, so the result could not be confirmed. ${UNCHANGED} Check the status before trying again.`;
    if (code === "output_truncated" || code === "provider_incomplete") return `Claude stopped before a complete proposal was returned, so the result could not be confirmed. ${UNCHANGED} Check the status before trying again.`;
    return `The generation result could not be confirmed. ${UNCHANGED} Check the status before trying again.`;
  }
  if (operation?.status === "stale" || code === "authorization_or_context_changed" || code === "authorization_or_context_changed_before_provider" || code === "draft_changed_by_candidate_acceptance" || code === "proposal_submitted") {
    return `This generation result is no longer current because the draft, access, or proposal status changed. ${UNCHANGED}`;
  }
  if (code === "input_limit_exceeded") return `This proposal is too large for the configured generation input limit. ${UNCHANGED} Shorten the intake, current proposal text, or supporting documents, then try again.`;
  if (code === "budget_exhausted") return `The configured AI budget is unavailable or exhausted. ${UNCHANGED}`;
  if (code === "provider_not_configured" || code === "pricing_not_configured" || code === "provider_mode_mismatch") return `Generation is unavailable because the AI provider is not configured correctly. ${UNCHANGED}`;
  if (code === "context_unavailable") return `The saved intake could not be loaded for generation. ${UNCHANGED}`;
  if (code === "provider_refused") return `Claude refused this generation request. ${UNCHANGED}`;
  if (code.startsWith("provider_rejected") || code === "mock_rejected") return `The AI provider rejected this generation request. ${UNCHANGED}`;
  if (code === "provider_malformed_json" || code === "provider_schema_invalid" || code === "provider_section_mismatch" || code === "provider_duplicate_sections" || code === "provider_unauthorized_source" || code === "provider_empty_response") {
    return `The generated proposal did not match the required structure. ${UNCHANGED}`;
  }
  if (code === "provider_financial_change") return "The suggested wording changed a confirmed amount, so it was not used. Your section is unchanged. Edit prices in the intake.";
  if (code === "generation_step_failed" || code === "candidate_receipt_unconfirmed" || code === "provider_call_guard_denied") {
    return `Generation stopped before a proposal candidate could be saved. ${UNCHANGED}`;
  }
  return `Generation failed. ${UNCHANGED}`;
}

export function generationQueueErrorMessage(code: string | undefined, message = ""): string {
  if (code === "42501") return "Generation requires the current assigned owner and editing lease.";
  if (code === "40001") return "The saved draft revision changed. Refresh before generating.";
  if (code === "53300") return "The workspace generation concurrency limit has been reached. Wait for the current generation to finish.";
  if (code === "P0001") return "The configured AI budget is unavailable or exhausted.";
  if (code === "22001" || message.includes("generation context exceeds configured limit")) return "This proposal is too large to generate. Shorten the intake or supporting documents, then try again.";
  if (code === "23505") return "This generation request was already used with different draft content. Refresh and try again.";
  if (code === "55000") return "Generation is turned off or unavailable for this workspace.";
  if (code === "22023" && message.includes("meaningful intake")) return "Add meaningful intake or supporting evidence before generating.";
  if (code === "22023") return "Check the generation scope and saved intake, then try again.";
  return "Generation could not be queued for this draft.";
}

export function latestFullGeneration(operations: GenerationOperationView[]): GenerationOperationView | undefined {
  return operations.find((operation) => operation.kind === "generate_full");
}

export function pendingFullCandidate(candidates: GenerationCandidateView[]): GenerationCandidateView | undefined {
  return candidates.find((candidate) => candidate.kind === "generate_full" && (candidate.state === "pending" || candidate.state === "stale"));
}

export function generationStageIndex(input: {
  starting: boolean;
  status?: string;
  providerStartedAt?: string | null;
  candidateId?: string | null;
  hasPendingCandidate: boolean;
}): number {
  if (input.starting) return 0;
  if (input.hasPendingCandidate) return GENERATION_STAGES.length;
  if (input.status === "succeeded") return 3;
  if (input.status === "running" && input.providerStartedAt) return 2;
  if (input.status === "running" || input.status === "queued") return 1;
  if (input.starting || !input.status) return 0;
  return 0;
}

export function generationStageLabel(index: number): GenerationStage {
  return GENERATION_STAGES[Math.max(0, Math.min(index, GENERATION_STAGES.length - 1))] ?? GENERATION_STAGES[0];
}

export function intakeGenerationPhase(operations: GenerationOperationView[], candidates: GenerationCandidateView[]): IntakeGenerationPhase {
  const latest = latestFullGeneration(operations);
  if (isGenerationBusy(latest?.status) || operations.some((operation) => isGenerationBusy(operation.status))) return "loading";
  if (pendingFullCandidate(candidates)) return "success";
  if (latest?.status === "succeeded" && latest.candidate_id && !candidates.some((candidate) => candidate.id === latest.candidate_id)) return "loading";
  if (latest && (latest.status === "failed" || latest.status === "unknown" || latest.status === "stale") && !pendingFullCandidate(candidates)) return "failure";
  return "idle";
}

export function shouldRecoverIntakeGeneration(operations: GenerationOperationView[], candidates: GenerationCandidateView[]): boolean {
  const phase = intakeGenerationPhase(operations, candidates);
  return phase === "loading" || phase === "success" || phase === "failure";
}

export function canRetryGeneration(operation: GenerationOperationView | undefined, requestError: string): boolean {
  if (operation?.status === "unknown") return false;
  if (requestError && !operation) return true;
  return operation?.status === "failed" || operation?.status === "stale" || Boolean(requestError);
}
