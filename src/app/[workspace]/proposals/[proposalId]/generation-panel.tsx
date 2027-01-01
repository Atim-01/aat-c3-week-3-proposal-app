"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProposalDocument } from "@/lib/db/database.types";
import type { NarrativeSectionKey } from "@/lib/ai/schema";
import { candidatePresentation, changedSectionBodies } from "@/lib/proposals/editor-state";
import { termsStatus, timelineStatus } from "@/lib/intake/status";
import { generationFailureMessage, generationProgressMessage, isGenerationBusy } from "@/lib/proposals/generation-progress";
import { editorSourcesPanel, type EvidenceSource, type SourceFile } from "@/lib/files/sources";

type Lease = { token: string; instanceId: string; fence: number; ownerEpoch: number; revision: number } | null;
type Candidate = { id: string; kind: string; section_key: string | null; state: string; document: ProposalDocument; gaps: { field: string; kind: string; severity: string; message: string }[]; warnings: string[]; base_revision: number; created_at: string; model_id: string | null; input_tokens: number | null; output_tokens: number | null; evidence_sources?: EvidenceSource[] | null };
type Operation = { id: string; kind: string; section_key: string | null; status: string; provider_mode: string; model_id: string | null; last_error_code: string | null; created_at: string; completed_at: string | null };
const sectionLabels: Record<string, string> = { executive_summary: "Executive summary", objectives: "Objectives", solution: "Solution", scope: "Scope", deliverables: "Deliverables", timeline: "Timeline", investment: "Investment", assumptions: "Assumptions", terms: "Terms", next_steps: "Next steps" };
const order: NarrativeSectionKey[] = ["executive_summary", "objectives", "solution", "scope", "deliverables", "assumptions", "next_steps"];
const navOrder = ["executive_summary", "objectives", "solution", "scope", "deliverables", "timeline", "investment", "assumptions", "terms", "next_steps"] as const;
const canonicalKeys = new Set(["timeline", "investment", "terms"]);

export function GenerationPanel(props: { orgId: string; proposalId: string; versionId: string; initialDocument: ProposalDocument; revision: number; lease: Lease; leaseActive: boolean; disabled: boolean; files?: SourceFile[]; gaps?: { message: string }[]; intake?: Record<string, unknown>; commercial?: Record<string, unknown>; onRevision(revision: number): void; onUnsavedChange(value: boolean): void; onOpenIntake?: () => void }) {
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}`;
  const [document, setDocument] = useState<ProposalDocument>(props.initialDocument);
  const savedDocumentRef = useRef<ProposalDocument>(props.initialDocument);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [sectionKey, setSectionKey] = useState<string>("executive_summary");
  const [instruction, setInstruction] = useState("");
  const [status, setStatus] = useState("");
  const [dirtySections, setDirtySections] = useState<Record<string, string>>({});
  const dirtyRef = useRef<Record<string, string>>({});
  const savingRef = useRef(false);
  const lastRevision = useRef(props.revision);
  const operationsRef = useRef<Operation[]>([]);
  const generateLock = useRef(false);
  const [generateStarting, setGenerateStarting] = useState(false);
  const [conflict, setConflict] = useState("");
  const notifyUnsaved = props.onUnsavedChange;
  useEffect(() => { lastRevision.current = props.revision; }, [props.revision]);
  useEffect(() => {
    if (Object.keys(dirtyRef.current).length) return;
    savedDocumentRef.current = props.initialDocument;
    setDocument(props.initialDocument);
  }, [props.initialDocument]);

  const load = useCallback(async () => {
    const requestHistory = () => fetch(`${endpoint}/generate`, { cache: "no-store" }).catch(() => null);
    let response = await requestHistory();
    if (response?.status === 401) {
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      response = await requestHistory();
    }
    if (!response) { setStatus("Connection unavailable. Current section text remains in this tab."); return; }
    if (response.status === 401 || response.status === 403 || response.status === 404) {
      const access = await fetch(endpoint, { cache: "no-store" }).catch(() => null);
      if (access && (access.status === 401 || access.status === 403 || access.status === 404)) {
        const empty = { schemaVersion: "proposal-v1" as const, sections: [] };
        savedDocumentRef.current = empty; setDocument(empty); dirtyRef.current = {}; setDirtySections({}); notifyUnsaved(false); setStatus("Authorized proposal access ended. Confidential proposal text was cleared."); return;
      }
      setStatus(access?.ok ? "Generation history could not be loaded. Saved proposal text remains available. Retry in a moment." : "Generation history could not be confirmed. Saved proposal text remains in this tab.");
      return;
    }
    if (!response.ok) { setStatus("Generation history is temporarily unavailable."); return; }
    const data = await response.json().catch(() => null);
    if (data && Array.isArray(data.operations) && Array.isArray(data.candidates)) { operationsRef.current = data.operations; setOperations(data.operations); setCandidates(data.candidates); }
  }, [endpoint, notifyUnsaved]);

  useEffect(() => { const initial = window.setTimeout(() => void load(), 0); const timer = window.setInterval(() => { if (operationsRef.current.some((item) => isGenerationBusy(item.status))) void load(); }, 1500); return () => { window.clearTimeout(initial); window.clearInterval(timer); }; }, [load]);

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
    savingRef.current = true; setStatus("Saving proposal sections…");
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
    if (generateLock.current || generateStarting || operationsRef.current.some((operation) => isGenerationBusy(operation.status) || operation.status === "unknown")) { setStatus(operationsRef.current.some((operation) => operation.status === "unknown") ? "The previous generation result could not be confirmed. Check the status before trying again." : "A generation operation is already running. Wait for it to finish before starting another."); return; }
    if (!lease || !props.leaseActive || props.disabled || Object.keys(dirtyRef.current).length) { setStatus("Save all pending edits and confirm editing access before generation."); return; }
    if (kind === "regenerate_section" && canonicalKeys.has(sectionKey)) { setStatus("Timeline, investment and terms come from confirmed intake details and cannot be regenerated. Edit them in intake."); return; }
    generateLock.current = true; setGenerateStarting(true);
    try {
      const response = await fetch(`${endpoint}/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch, expectedRevision: props.revision, requestKey: crypto.randomUUID(), kind, sectionKey: kind === "regenerate_section" ? sectionKey : undefined, editorialInstruction: instruction }) }).catch(() => null);
      const data = await response?.json().catch(() => ({}));
      if (!response?.ok) { setStatus(data?.error ?? "Generation could not be queued. No proposal content was changed."); return; }
      setInstruction(""); setStatus(`${generationProgressMessage(String(data.status ?? "queued"))}. Review the separate candidate before accepting.`); await load();
    } finally { generateLock.current = false; setGenerateStarting(false); }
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
  const busy = generateStarting || operations.some((operation) => isGenerationBusy(operation.status));
  const unresolvedUnknown = operations.some((operation) => operation.status === "unknown");
  const blocked = props.disabled || !props.leaseActive || !props.lease;
  const selectedCanonical = canonicalKeys.has(sectionKey);
  const selectedBody = dirtySections[sectionKey] ?? currentSections.get(sectionKey) ?? "";
  const sectionStatus = (key: string) => {
    if (key === "timeline") return timelineStatus(String(props.intake?.proposed_timeline ?? currentSections.get("timeline") ?? ""));
    if (key === "investment") return timelineStatus(String(props.intake?.estimated_pricing ?? ""));
    if (key === "terms") return termsStatus(document.sections);
    return currentSections.get(key) ? "Ready" : "Empty";
  };
  const pendingCandidate = candidates.find((candidate) => candidate.state === "pending" || candidate.state === "stale");
  const sourceDocuments = editorSourcesPanel(props.files ?? [], candidates);
  return <section className="editor-workspace" aria-labelledby="generation-title">
    <h2 id="generation-title" className="sr-only">Proposal editor</h2>
    {status ? <p className="form-hint" role="status" aria-live="polite">{status}</p> : null}
    {conflict && <div className="recovery-callout"><strong>Verification needed</strong><p>{conflict}</p><button type="button" className="quiet-button" onClick={() => void verifyAndRetry()}>Verify revision and retry</button><button type="button" className="quiet-button" onClick={copyUnsaved}>Copy unsaved section text</button><pre>{conflict.startsWith("{") ? conflict : ""}</pre></div>}
    {busy && <p className="status-banner" role="status">{generationProgressMessage(operations.find((operation) => isGenerationBusy(operation.status))?.status)}</p>}
    {(operations[0]?.status === "failed" || operations[0]?.status === "unknown" || operations[0]?.status === "stale") && <p className="status-banner is-error">{generationFailureMessage(operations[0])}</p>}
    <div className="editor-columns">
      <nav className="editor-nav" aria-label="Proposal sections">
        <strong>Proposal sections</strong>
        <label className="mobile-section-select">Section<select value={sectionKey} onChange={(event) => setSectionKey(event.target.value)}>{navOrder.map((key) => <option key={key} value={key}>{sectionLabels[key]}</option>)}</select></label>
        <div className="editor-nav-list">{navOrder.map((key) => <button key={key} type="button" className={sectionKey === key ? "is-active" : ""} onClick={() => setSectionKey(key)}><span>{sectionLabels[key]}</span><span className={canonicalKeys.has(key) && sectionStatus(key) !== "Confirmed" ? "is-neutral-status" : ""}>{sectionStatus(key)}</span></button>)}</div>
      </nav>
      <div className="editor-main">
        <div className="editor-main-head">
          <div><p className="form-hint">{selectedCanonical ? `${sectionStatus(sectionKey)} intake section` : "Editable narrative"}</p><h2>{sectionLabels[sectionKey]}</h2></div>
          <div className="inline-actions">
            <button type="button" className="quiet-button" disabled={blocked || busy || unresolvedUnknown || Object.keys(dirtySections).length > 0} onClick={() => void generate("generate_full")}>Generate full proposal</button>
            <button type="button" className="primary-button" disabled={blocked || busy || unresolvedUnknown || selectedCanonical || Object.keys(dirtySections).length > 0} onClick={() => void generate("regenerate_section")}>Regenerate section</button>
          </div>
        </div>
        <label>Optional writing guidance<textarea rows={2} maxLength={2000} value={instruction} onChange={(event) => setInstruction(event.target.value)} placeholder="Describe the tone or improvements you would like." /></label>
        {pendingCandidate ? <CandidateReview candidate={pendingCandidate} revision={props.revision} sectionKey={sectionKey} currentSections={currentSections} blocked={blocked} dirty={Object.keys(dirtySections).length > 0} onAccept={() => void accept(pendingCandidate)} onDiscard={() => void discard(pendingCandidate)} /> : null}
        {selectedCanonical ? <div className="canonical-panel"><p><button type="button" className="text-action is-primary" onClick={props.onOpenIntake}>Edit in intake →</button></p><pre>{selectedBody || "Complete intake to fill this section."}</pre></div> : <label className="generation-section">{sectionLabels[sectionKey]}<textarea rows={12} maxLength={8000} disabled={blocked} value={selectedBody} onChange={(event) => editSection(sectionKey as NarrativeSectionKey, event.target.value)} /><small>{dirtySections[sectionKey] !== undefined ? "Unsaved section edit" : currentSections.has(sectionKey) ? "Saved narrative" : "Not generated"}</small></label>}
      </div>
      <aside className="editor-context">
        <div className="context-block">
          <strong>Sources and gaps</strong>
          {sourceDocuments.length ? sourceDocuments.map((file) => <div className="file-row source-file-row" key={file.id}><strong>{file.name}</strong><small>Included supporting document</small></div>) : <p className="empty-state">No supporting documents included.</p>}
        </div>
        <div className="context-block">
          {(pendingCandidate?.gaps ?? props.gaps ?? []).length ? <div className="status-banner is-warn"><strong>Information gaps</strong><ul>{(pendingCandidate?.gaps ?? props.gaps ?? []).map((gap, index) => <li key={index}>{gap.message}</li>)}</ul></div> : null}
        </div>
        <div className="context-block">
          <strong>Generation activity</strong>
          {operations.length ? operations.slice(0, 6).map((operation) => <div className="file-row" key={operation.id}><strong>{operation.kind === "generate_full" ? "Full proposal" : `Section: ${sectionLabels[operation.section_key ?? ""] ?? operation.section_key}`}</strong><small>{operation.status} · {operation.provider_mode === "mock" ? "Mock preview" : operation.provider_mode}</small></div>) : <p className="empty-state">No generation activity yet.</p>}
        </div>
      </aside>
    </div>
  </section>;
}

function CandidateReview(props: { candidate: Candidate; revision: number; sectionKey: string; currentSections: Map<string, string>; blocked: boolean; dirty: boolean; onAccept: () => void; onDiscard: () => void }) {
  const presentation = candidatePresentation(props.candidate.state, props.candidate.base_revision, props.revision);
  return <article className="candidate-card"><header><strong>{props.candidate.kind === "generate_full" ? "Full proposal candidate" : `Candidate: ${sectionLabels[props.candidate.section_key ?? ""] ?? props.candidate.section_key}`}</strong><small>{presentation.label}</small></header>
    {props.candidate.document.sections.filter((section) => props.candidate.kind === "generate_full" || section.key === props.candidate.section_key || section.key === props.sectionKey).map((section) => <div className="candidate-section" key={section.key}><strong>{sectionLabels[section.key] ?? section.key}</strong><p><span className="form-hint">Current saved content:</span><br />{props.currentSections.get(section.key) || "(empty)"}</p><p><span className="form-hint">Candidate:</span><br />{section.body}</p></div>)}
    {props.candidate.gaps.length > 0 && <div><strong>Information gaps</strong><ul>{props.candidate.gaps.map((gap, index) => <li key={`${gap.field}-${index}`}>{gap.message}</li>)}</ul></div>}
    {props.candidate.model_id === "mock-proposal-v1" && <small>Mock preview</small>}
    {presentation.explanation && <p className="form-hint">{presentation.explanation}</p>}
    <div className="inline-actions">{presentation.actionable && <button type="button" className="primary-button" disabled={props.blocked || props.dirty} onClick={props.onAccept}>Accept candidate</button>}{presentation.canDiscard && <button type="button" className="quiet-button" onClick={props.onDiscard}>Discard candidate</button>}</div>
  </article>;
}
