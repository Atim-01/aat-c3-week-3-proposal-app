export type SourceFile = {
  id: string;
  original_name: string;
  state: string;
  include_in_generation?: boolean;
  sha256?: string | null;
};

export type EvidenceSource = { id: string; name: string };

export type GenerationSourceCandidate = {
  state: string;
  evidence_sources?: EvidenceSource[] | null;
};

function uniqueById<T extends { id: string }>(items: T[]) {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (!item.id || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function includedReadySources(files: SourceFile[]): EvidenceSource[] {
  const seenHash = new Set<string>();
  const selected: EvidenceSource[] = [];
  for (const file of files) {
    if (file.state !== "ready" || file.include_in_generation !== true) continue;
    if (file.sha256) {
      if (seenHash.has(file.sha256)) continue;
      seenHash.add(file.sha256);
    }
    selected.push({ id: file.id, name: file.original_name });
  }
  return uniqueById(selected);
}

export function sourcesUsedByGeneration(candidates: GenerationSourceCandidate[]): EvidenceSource[] | null {
  const current = candidates.find((candidate) => candidate.state === "pending" || candidate.state === "stale")
    ?? candidates.find((candidate) => candidate.state === "accepted");
  if (!current || !Array.isArray(current.evidence_sources)) return null;
  return uniqueById(current.evidence_sources.filter((source) => source && typeof source.id === "string" && typeof source.name === "string"));
}

export function editorSourcesPanel(files: SourceFile[], candidates: GenerationSourceCandidate[]): EvidenceSource[] {
  return sourcesUsedByGeneration(candidates) ?? includedReadySources(files);
}
