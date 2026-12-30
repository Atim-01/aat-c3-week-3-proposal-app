export type RecoveryDecision = "clear-access-lost" | "retain-uncertain" | "retain-lease-ended" | "already-committed" | "conflict" | "retry-save" | "clean";

export function decideDraftRecovery(input: {
  authenticated: boolean;
  activeMembership: boolean;
  assignedOwner: boolean;
  editableDraft: boolean;
  leaseValid: boolean;
  hasUnsaved: boolean;
  expectedRevision: number;
  latestRevision: number;
  localMatchesLatest: boolean;
}): RecoveryDecision {
  if (!input.authenticated || !input.activeMembership || !input.assignedOwner || !input.editableDraft) return "clear-access-lost";
  if (!input.leaseValid) return "retain-lease-ended";
  if (!input.hasUnsaved) return "clean";
  if (input.latestRevision > input.expectedRevision) return input.localMatchesLatest ? "already-committed" : "conflict";
  if (input.latestRevision < input.expectedRevision) return "conflict";
  return input.localMatchesLatest ? "clean" : "retry-save";
}
