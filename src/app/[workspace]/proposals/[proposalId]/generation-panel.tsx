"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProposalDocument } from "@/lib/db/database.types";
import type { NarrativeSectionKey } from "@/lib/ai/schema";
import { candidatePresentation, changedSectionBodies } from "@/lib/proposals/editor-state";

type Lease = { token: string; instanceId: string; fence: number; ownerEpoch: number; revision: number } | null;
type Candidate = { id: string; kind: string; section_key: string | null; state: string; document: ProposalDocument; gaps: { field: string; kind: string; severity: string; message: string }[]; warnings: string[]; base_revision: number; created_at: string; model_id: string | null; input_tokens: number | null; output_tokens: number | null };
type Operation = { id: string; kind: string; section_key: string | null; status: string; provider_mode: string; model_id: string | null; last_error_code: string | null; created_at: string; completed_at: string | null };
const sectionLabels: Record<NarrativeSectionKey, string> = { executive_summary: "Executive summary", objectives: "Objectives", solution: "Solution", scope: "Scope", deliverables: "Deliverables", assumptions: "Assumptions", next_steps: "Next steps" };
const order: NarrativeSectionKey[] = ["executive_summary", "objectives", "solution", "scope", "deliverables", "assumptions", "next_steps"];

export function GenerationPanel(props: { orgId: string; proposalId: string; versionId: string; initialDocument: ProposalDocument; revision: number; lease: Lease; leaseActive: boolean; disabled: boolean; onRevision(revision: number): void; onUnsavedChange(value: boolean): void }) {
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}`;
  const [document, setDocument] = useState<ProposalDocument>(props.initialDocument);
  const savedDocumentRef = useRef<ProposalDocument>(props.initialDocument);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [sectionKey, setSectionKey] = useState<NarrativeSectionKey>("executive_summary");
  const [instruction, setInstruction] = useState("");
  const [status, setStatus] = useState("");
  const [dirtySections, setDirtySections] = useState<Record<string, string>>({});
  const dirtyRef = useRef<Record<string, string>>({});
  const savingRef = useRef(false);
  const lastRevision = useRef(props.revision);
  const [conflict, setConflict] = useState("");
  const notifyUnsaved = props.onUnsavedChange;
  useEffect(() => { lastRevision.current = props.revision; }, [props.revision]);
  useEffect(() => {
    if (Object.keys(dirtyRef.current).length) return;
    savedDocumentRef.current = props.initialDocument;
    setDocument(props.initialDocument);
  }, [props.initialDocument]);

  const load = useCallback(async () => {
    const response = await fetch(`${endpoint}/generate`, { cache: "no-store" }).catch(() => null);
    if (!response) { setStatus("Connection unavailable. Current section text remains in this tab."); return; }
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      const empty = { schemaVersion: "proposal-v1" as const, sections: [] };
      savedDocumentRef.current = empty; setDocument(empty); dirtyRef.current = {}; setDirtySections({}); notifyUnsaved(false); setStatus("Authorized proposal access ended. Confidential proposal text was cleared."); return;
    }
    if (!response.ok) { setStatus("Generation history is temporarily unavailable."); return; }
    const data = await response.json().catch(() => null);
    if (data && Array.isArray(data.operations) && Array.isArray(data.candidates)) { setOperations(data.operations); setCandidates(data.candidates); }
  }, [endpoint, notifyUnsaved]);

  useEffect(() => { const initial = window.setTimeout(() => void load(), 0); const timer = window.setInterval(() => { if (operations.some((item) => item.status === "queued" || item.status === "running")) void load(); }, 1500); return () => { window.clearTimeout(initial); window.clearInterval(timer); }; }, [load, operations]);

  const editSection = (key: NarrativeSectionKey, body: string) => {
    setDocument((current) => {
      const existing = current.sections.find((section) => section.key === key);
      const sections = existing ? current.sections.map((section) => section.key === key ? { ...section, body } : section) : [...current.sections, { key, body, sourceRefs: [] }];
      return { ...current, sections };
    });
    dirtyRef.current = { ...dirtyRef.current, [key]: body }; setDirtySections({ ...dirtyRef.current }); props.onUnsavedChange(true); setConflict(""); setStatus("Unsaved section changes. Autosave is pending.");
  };

  const saveSections = useCallback(async () => {
    const lease = props.lease;
    if (!lease || !props.leaseActive || props.disabled || savingRef.current || !Object.keys(dirtyRef.current).length) return;
    const snapshot = { ...dirtyRef.current };
    const changedSnapshot = changedSectionBodies(snapshot, savedDocumentRef.current.sections);
    if (!Object.keys(changedSnapshot).length) {
      dirtyRef.current = {}; setDirtySections({}); notifyUnsaved(false); setStatus("Section text matches the last confirmed save. No revision was created."); return;
    }
    savingRef.current = true; setStatus("Saving proposal sections with the current edit lease and revision…");
    try {
      for (const key of order) {
        if (!(key in changedSnapshot)) continue;
        const response = await fetch(`${endpoint}/sections`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch, expectedRevision: lastRevision.current, sectionKey: key, body: changedSnapshot[key] }) }).catch(() => null);
        const data = await response?.json().catch(() => ({}));
        if (!response?.ok || !Number.isInteger(data.revision)) { setConflict(data.error ?? "Section save is unconfirmed. Verify the lease and compare the latest revision before retrying."); setStatus("Unsaved section text is retained in this tab; no Saved status was reported."); return; }
        lastRevision.current = data.revision; props.onRevision(data.revision);
        const savedSections = savedDocumentRef.current.sections.some((section) => section.key === key)
          ? savedDocumentRef.current.sections.map((section) => section.key === key ? { ...section, body: changedSnapshot[key] } : section)
          : [...savedDocumentRef.current.sections, { key: key as NarrativeSectionKey, body: changedSnapshot[key], sourceRefs: [] }];
        savedDocumentRef.current = { ...savedDocumentRef.current, sections: savedSections };
        if (dirtyRef.current[key] === changedSnapshot[key]) { const remaining = { ...dirtyRef.current }; delete remaining[key]; dirtyRef.current = remaining; setDirtySections(remaining); props.onUnsavedChange(Object.keys(remaining).length > 0); }
      }
      if (!Object.keys(dirtyRef.current).length) { setDirtySections({}); props.onUnsavedChange(false); setStatus("Proposal sections saved."); }
      else setStatus("Earlier section changes saved; newer typing remains unsaved.");
      await load();
    } finally { savingRef.current = false; }
  }, [endpoint, load, notifyUnsaved, props]);

  useEffect(() => {
    if (!Object.keys(dirtySections).length || !props.leaseActive || props.disabled) return;
    const timer = window.setTimeout(() => void saveSections(), 1000);
    return () => window.clearTimeout(timer);
  }, [dirtySections, props.disabled, props.leaseActive, saveSections]);

  async function verifyAndRetry() {
    if (!props.lease || !props.leaseActive) { setStatus("Reacquire and verify the editing lease before retrying section changes."); return; }
    const latestResponse = await fetch(endpoint, { cache: "no-store" }).catch(() => null);
    if (!latestResponse?.ok) { setStatus("Could not verify access. Unsaved section text remains in this tab."); return; }
    const latest = await latestResponse.json().catch(() => null);
    const version = latest?.version;
    if (!version || version.id !== props.versionId) { setStatus("Draft version changed. No section was written; compare the latest version manually."); return; }
    if (Number(version.revision) !== lastRevision.current) {
      setConflict("A newer revision exists. Compare saved sections below, then load the latest or copy your unsaved text."); setStatus("No stale section write was attempted."); return;
    }
    setConflict(""); await saveSections();
  }

  function copyUnsaved() {
    const payload = JSON.stringify({ sections: dirtyRef.current, state: "unsaved" }, null, 2);
    void navigator.clipboard.writeText(payload).then(() => setStatus("Unsaved section changes copied. They are not saved until the status confirms a successful revision.")).catch(() => { setConflict(payload); setStatus("Clipboard unavailable. Select the recovery text shown below and copy it manually."); });
  }

  async function generate(kind: "generate_full" | "regenerate_section") {
    const lease = props.lease;
    if (!lease || !props.leaseActive || props.disabled || Object.keys(dirtyRef.current).length) { setStatus("Save all pending edits and verify the current lease before generation."); return; }
    const response = await fetch(`${endpoint}/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch, expectedRevision: props.revision, requestKey: crypto.randomUUID(), kind, sectionKey: kind === "regenerate_section" ? sectionKey : undefined, editorialInstruction: instruction }) }).catch(() => null);
    const data = await response?.json().catch(() => ({}));
    if (!response?.ok) { setStatus(data?.error ?? "Generation could not be queued. No proposal content was changed."); return; }
    setInstruction(""); setStatus(`Generation queued (${data.provider}; operation ${String(data.operationId).slice(0, 8)}). Review the separate candidate before accepting.`); await load();
  }

  async function accept(candidate: Candidate) {
    const lease = props.lease;
    if (!lease || !props.leaseActive || props.disabled || Object.keys(dirtyRef.current).length) { setStatus("Save local edits and verify the current lease before accepting a candidate."); return; }
    const response = await fetch(`${endpoint}/candidates/${candidate.id}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch, expectedRevision: props.revision }) }).catch(() => null);
    const data = await response?.json().catch(() => ({}));
    if (!response?.ok) { setStatus(data?.error ?? "Candidate is stale or access could not be verified. No content was applied."); await load(); return; }
    lastRevision.current = data.revision; props.onRevision(data.revision); setStatus("Candidate accepted. The saved draft revision advanced; other sections and commercial values were preserved for section regeneration.");
    const latest = await fetch(endpoint, { cache: "no-store" }).then((res) => res.ok ? res.json() : null).catch(() => null);
    if (latest?.version?.proposal_document) { const saved = latest.version.proposal_document as ProposalDocument; savedDocumentRef.current = saved; setDocument(saved); }
    await load();
  }

  async function discard(candidate: Candidate) {
    const response = await fetch(`${endpoint}/candidates/${candidate.id}`, { method: "DELETE" }).catch(() => null);
    const data = await response?.json().catch(() => ({})); setStatus(response?.ok && data?.discarded ? "Candidate discarded; the saved draft was unchanged." : data?.error ?? "Candidate could not be discarded."); await load();
  }

  const currentSections = useMemo(() => new Map(document.sections.map((section) => [section.key, section.body])), [document]);
  const busy = operations.some((operation) => ["queued", "running", "unknown"].includes(operation.status));
  const blocked = props.disabled || !props.leaseActive || !props.lease;
  return <section className="team-section generation-panel" aria-labelledby="generation-title">
    <h2 id="generation-title">Proposal sections and generation</h2>
    <p>Mock generation is synthetic. Generation creates a separate candidate and never saves it into the draft automatically.</p>
    <p className="form-hint" role="status" aria-live="polite">{status || "Ready. Save draft changes before generating or accepting a candidate."}</p>
    {conflict && <div className="recovery-callout"><strong>Verification needed</strong><p>{conflict}</p><button type="button" className="quiet-button" onClick={() => void verifyAndRetry()}>Verify revision &amp; retry</button><button type="button" className="quiet-button" onClick={copyUnsaved}>Copy unsaved section text</button><pre>{conflict.startsWith("{") ? conflict : ""}</pre></div>}
    <div className="inline-actions"><button type="button" className="primary-button" disabled={blocked || busy || Object.keys(dirtySections).length > 0} onClick={() => void generate("generate_full")}>Generate full proposal</button></div>
    <label>Regenerate section<select value={sectionKey} onChange={(event) => setSectionKey(event.target.value as NarrativeSectionKey)}>{order.map((key) => <option value={key} key={key}>{sectionLabels[key]}</option>)}</select></label>
    <label>Optional editorial instruction<textarea rows={2} maxLength={2000} value={instruction} onChange={(event) => setInstruction(event.target.value)} placeholder="Describe a tone or emphasis. This text is treated as untrusted editorial input." /></label>
    <button type="button" className="quiet-button" disabled={blocked || busy || Object.keys(dirtySections).length > 0} onClick={() => void generate("regenerate_section")}>Regenerate selected section</button>

    <h3>Draft sections</h3>
    {order.map((key) => <div className="generation-section" key={key}><label htmlFor={`generation-section-${key}`}>{sectionLabels[key]}</label><textarea id={`generation-section-${key}`} rows={4} maxLength={8000} disabled={blocked} value={dirtySections[key] ?? currentSections.get(key) ?? ""} onChange={(event) => editSection(key, event.target.value)} /><small>{dirtySections[key] !== undefined ? "Unsaved section edit" : currentSections.has(key) ? "Saved narrative" : "Not generated"}</small></div>)}

    <h3>Generation activity</h3>
    {operations.length ? operations.slice(0, 8).map((operation) => <div className="file-row" key={operation.id}><strong>{operation.kind === "generate_full" ? "Full proposal" : `Section: ${operation.section_key}`}</strong><small>{operation.status} · {operation.provider_mode}{operation.model_id ? ` · ${operation.model_id}` : ""} · ref {operation.id.slice(0, 8)}</small>{operation.last_error_code && <small>Recovery code: {operation.last_error_code}</small>}</div>) : <p className="empty-state">No generation operations yet.</p>}
    <h3>Candidate review</h3>
    {candidates.length ? candidates.slice(0, 5).map((candidate) => { const presentation = candidatePresentation(candidate.state, candidate.base_revision, props.revision); return <article className="candidate-card" key={candidate.id}><header><strong>{candidate.kind === "generate_full" ? "Full proposal candidate" : `Candidate: ${candidate.section_key}`}</strong><small>{presentation.label} · ref {candidate.id.slice(0, 8)}</small></header>
      {candidate.document.sections.map((section) => <div className="candidate-section" key={section.key}><strong>{sectionLabels[section.key as NarrativeSectionKey] ?? section.key}</strong><p><span className="form-hint">Current saved content:</span><br />{currentSections.get(section.key) || "(empty)"}</p><p><span className="form-hint">Candidate:</span><br />{section.body}</p><small>Sources: {section.sourceRefs.join(", ") || "none"}</small></div>)}
      {candidate.gaps.length > 0 && <div><strong>Information gaps</strong><ul>{candidate.gaps.map((gap, index) => <li key={`${gap.field}-${index}`}>{gap.message}</li>)}</ul></div>}{candidate.warnings.length > 0 && <div><strong>Warnings</strong><ul>{candidate.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
      {candidate.model_id === "mock-proposal-v1" && <small>Mock provider output and usage are synthetic, not a real Claude result or charge.</small>}
      {presentation.explanation && <p className="form-hint" role="status">{presentation.explanation}</p>}
      {(presentation.actionable || presentation.canDiscard) && <div className="inline-actions">{presentation.actionable && <button type="button" className="primary-button" disabled={blocked || Object.keys(dirtySections).length > 0} aria-disabled={blocked || Object.keys(dirtySections).length > 0} onClick={() => void accept(candidate)}>Accept candidate</button>}{presentation.canDiscard && <button type="button" className="quiet-button" onClick={() => void discard(candidate)}>Discard candidate</button>}</div>}
    </article>; }) : <p className="empty-state">No candidates are waiting for review.</p>}
  </section>;
}
