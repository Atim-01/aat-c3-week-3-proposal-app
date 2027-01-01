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

export function generationFailureMessage(operation: GenerationOperationView | undefined): string {
  const code = operation?.last_error_code ?? "";
  if (operation?.status === "unknown") return "The generation result could not be confirmed. Saved intake was not changed. Check the status before trying again.";
  if (operation?.status === "stale") return "This generation result is no longer current. Saved intake was not changed.";
  if (code === "budget_exhausted" || code === "provider_not_configured") return "Generation is unavailable with the current provider configuration. Saved intake was not changed.";
  if (code === "context_unavailable") return "The saved intake could not be loaded for generation. Saved intake was not changed.";
  if (code === "provider_malformed_json" || code === "provider_schema_invalid" || code === "provider_section_mismatch" || code === "provider_duplicate_sections" || code === "provider_unauthorized_source" || code === "provider_empty_response") return "The generated proposal did not match the required structure. Saved intake was not changed.";
  return "Generation failed. Saved intake was not changed.";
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
