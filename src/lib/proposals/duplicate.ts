export function duplicateProposalTitle(title: string): string {
  const suffix = " (copy)";
  const base = title.trim() || "Proposal";
  if (`${base}${suffix}`.length <= 180) return `${base}${suffix}`;
  return `${base.slice(0, 180 - suffix.length).trimEnd()}${suffix}`;
}

export function canDuplicateProposal(role: string): boolean {
  return role !== "admin";
}
