type SectionText = { key: string; body: string };

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue((value as Record<string, unknown>)[key])]));
  return value;
}

export function sameDraftSnapshot(left: { intake: Record<string, unknown>; commercial: Record<string, unknown> }, right: { intake: Record<string, unknown>; commercial: Record<string, unknown> }): boolean {
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

export function changedSectionBodies(edits: Record<string, string>, savedSections: SectionText[]): Record<string, string> {
  const savedByKey = new Map(savedSections.map((section) => [section.key, section.body]));
  return Object.fromEntries(Object.entries(edits).filter(([key, body]) => (savedByKey.get(key) ?? "") !== body));
}

export function candidatePresentation(state: string, baseRevision: number, currentRevision: number) {
  const staleByRevision = state === "pending" && baseRevision !== currentRevision;
  const actionable = state === "pending" && !staleByRevision;
  const canDiscard = state === "pending";
  const label = staleByRevision ? `Stale · base revision ${baseRevision}; current revision ${currentRevision}` : state;
  const explanation = staleByRevision ? "This candidate is stale and cannot be accepted." : state === "stale" ? "This candidate cannot be accepted." : "";
  return { staleByRevision, actionable, canDiscard, label, explanation };
}
