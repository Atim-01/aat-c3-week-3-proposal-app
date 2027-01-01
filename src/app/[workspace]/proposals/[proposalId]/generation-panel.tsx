"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProposalDocument } from "@/lib/db/database.types";
import type { NarrativeSectionKey } from "@/lib/ai/schema";
import { candidatePresentation, changedSectionBodies } from "@/lib/proposals/editor-state";
import { termsStatus, timelineStatus } from "@/lib/intake/status";
import { generationFailureMessage, generationProgressMessage, isGenerationBusy } from "@/lib/proposals/generation-progress";
import { editorSourcesPanel, type EvidenceSource, type SourceFile } from "@/lib/files/sources";
import { formatCanonicalCommercial } from "@/lib/proposals/commercial-presentation";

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
  const selectedBody = dirtySections[sectionKey] ?? currentSections.get(sectionKey) ?? (sectionKey === "timeline" ? String(props.intake?.proposed_timeline ?? "") : sectionKey === "investment" ? formatCanonicalCommercial(props.commercial ?? {}, String(props.intake?.estimated_pricing ?? "")) : "");
  const sectionStatus = (key: string) => {
    if (key === "timeline") return timelineStatus(String(props.intake?.proposed_timeline ?? currentSections.get("timeline") ?? ""));
    if (key === "investment") return timelineStatus(String(props.intake?.estimated_pricing ?? ""));
    if (key === "terms") return termsStatus(document.sections);
    return currentSections.get(key) ? "Ready" : "Empty";
  };
  const pendingCandidate = candidates.find((candidate) => candidate.state === "pending" || candidate.state === "stale");
  const sourceDocuments = editorSourcesPanel(props.files ?? [], candidates);
  const hasSections = navOrder.some((key) => Boolean(currentSections.get(key)?.trim()));
  const candidateForSection = pendingCandidate && (pendingCandidate.kind === "generate_full" || pendingCandidate.section_key === sectionKey);
  const candidateBody = pendingCandidate?.document.sections.find((section) => section.key === sectionKey)?.body ?? "";
  const sectionReady = (key: string) => {
    if (canonicalKeys.has(key)) return sectionStatus(key) === "Confirmed" || Boolean(currentSections.get(key)?.trim());
    return Boolean(currentSections.get(key)?.trim()) || pendingCandidate?.kind === "generate_full";
  };
  return <section className="editor-workspace" aria-labelledby="generation-title">
    <h2 id="generation-title" className="sr-only">Proposal editor</h2>
    {status ? <p className="form-hint" role="status" aria-live="polite">{status}</p> : null}
    {conflict && <div className="recovery-callout"><strong>Verification needed</strong><p>{conflict}</p><button type="button" className="quiet-button" onClick={() => void verifyAndRetry()}>Verify revision and retry</button><button type="button" className="quiet-button" onClick={copyUnsaved}>Copy unsaved section text</button><pre>{conflict.startsWith("{") ? conflict : ""}</pre></div>}
    {busy && <div className="demo-alert info" role="status">{generationProgressMessage(operations.find((operation) => isGenerationBusy(operation.status))?.status)}</div>}
    {(operations[0]?.status === "failed" || operations[0]?.status === "unknown" || operations[0]?.status === "stale") && <div className="demo-alert error">{generationFailureMessage(operations[0])}</div>}
    <div className="editorgrid">
      <section className="demo-panel">
        <h3>Proposal sections</h3>
        <div className="section-list">{navOrder.map((key) => <button key={key} type="button" className={sectionKey === key ? "active" : ""} onClick={() => setSectionKey(key)}><span>{sectionLabels[key]}</span><span className={`dot${sectionReady(key) ? " ready" : ""}`} /></button>)}</div>
      </section>
      <section className="demo-panel editor-main">
        <div className="demo-between">
          <div><span className="labeltop">{selectedCanonical ? "Verified intake values" : "Proposal section"}</span><h2 style={{ fontSize: 20, margin: 0 }}>{sectionLabels[sectionKey]}</h2></div>
          <div className="editor-toolbar">
            <button type="button" className="primary-button" disabled={blocked || busy || unresolvedUnknown || selectedCanonical || Object.keys(dirtySections).length > 0 || Boolean(pendingCandidate)} onClick={() => void generate("regenerate_section")}>Regenerate section</button>
            <button type="button" className="quiet-button" disabled={blocked || busy || unresolvedUnknown || Object.keys(dirtySections).length > 0 || Boolean(pendingCandidate)} onClick={() => void generate("generate_full")}>Generate full proposal</button>
          </div>
        </div>
        {!hasSections && !pendingCandidate && !selectedCanonical ? <div className="demo-empty" style={{ marginTop: 18 }}><p>Generate a proposal from your completed intake.</p><button type="button" className="primary-button" disabled={blocked || busy || unresolvedUnknown} onClick={() => void generate("generate_full")}>Generate proposal</button></div> : <>
          {selectedBody || selectedCanonical ? <div className="demo-field"><label htmlFor="editor-body">{candidateForSection ? "Current saved section" : sectionLabels[sectionKey]}</label><textarea id="editor-body" rows={10} maxLength={8000} readOnly={blocked || selectedCanonical || Boolean(pendingCandidate)} value={selectedBody} onChange={(event) => { if (!selectedCanonical) editSection(sectionKey as NarrativeSectionKey, event.target.value); }} />{selectedCanonical ? <p className="tiny muted" style={{ marginTop: 8 }}>This section uses intake values. <button type="button" className="demo-link" onClick={props.onOpenIntake}>Edit in intake →</button></p> : null}</div> : null}
          {candidateForSection && pendingCandidate ? <CandidateReview candidate={pendingCandidate} revision={props.revision} sectionKey={sectionKey} candidateBody={candidateBody} blocked={blocked} dirty={Object.keys(dirtySections).length > 0} onAccept={() => void accept(pendingCandidate)} onDiscard={() => void discard(pendingCandidate)} /> : null}
          {pendingCandidate && !candidateForSection ? <div className="demo-alert info">A candidate is waiting for review in another section.</div> : null}
          {!pendingCandidate && !blocked && !selectedCanonical && hasSections ? <><div className="demo-field"><label htmlFor="instruction">Optional editorial instruction</label><textarea id="instruction" rows={2} maxLength={2000} value={instruction} onChange={(event) => setInstruction(event.target.value)} placeholder="e.g. Make this more concise and emphasize measurable outcomes" /></div><div className="demo-between" style={{ marginTop: 9 }}><span className="tiny muted">{dirtySections[sectionKey] !== undefined ? "Unsaved section changes." : "Changes are saved automatically."}</span></div></> : null}
        </>}
      </section>
      <aside className="demo-panel sources editor-context">
        <h3>Sources and gaps</h3>
        {sourceDocuments.length ? sourceDocuments.map((file) => <div className="source-row" key={file.id}><strong>{file.name}</strong><div className="tiny muted">{pendingCandidate || hasSections ? "Generation source" : "Included supporting document"}</div></div>) : <div className="demo-empty tiny" style={{ padding: 13 }}>No supporting documents included.</div>}
        {(pendingCandidate?.gaps ?? props.gaps ?? []).length ? <div className="demo-alert" style={{ padding: 9 }}><div><strong>Information gaps</strong>{(pendingCandidate?.gaps ?? props.gaps ?? []).map((gap, index) => <div key={index}>{gap.message}</div>)}</div></div> : null}
        {String(props.intake?.estimated_pricing ?? "").toLowerCase().includes("tbd") || String(props.commercial?.kind ?? "") === "tbd" ? <div className="demo-alert" style={{ padding: 9 }}>Pricing remains TBD.</div> : null}
        <h3 style={{ marginTop: 20 }}>Generation activity</h3>
        {operations.length ? operations.slice(0, 4).map((operation) => <div className="source-row" key={operation.id}><strong>{operation.kind === "generate_full" ? "Full proposal" : `Section: ${sectionLabels[operation.section_key ?? ""] ?? operation.section_key}`}</strong><div className="tiny muted">{operation.provider_mode === "mock" ? "Mock preview" : operation.provider_mode}</div><span className={`demo-badge ${operation.status === "succeeded" || operation.status === "accepted" ? "green" : operation.status === "failed" || operation.status === "unknown" ? "red" : ""}`}>{operation.status}</span></div>) : <div className="demo-empty tiny" style={{ padding: 13 }}>No generation activity yet.</div>}
      </aside>
    </div>
  </section>;
}

function CandidateReview(props: { candidate: Candidate; revision: number; sectionKey: string; candidateBody: string; blocked: boolean; dirty: boolean; onAccept: () => void; onDiscard: () => void }) {
  const presentation = candidatePresentation(props.candidate.state, props.candidate.base_revision, props.revision);
  return <div className="candidate">
    <div className="demo-between"><h3 style={{ margin: 0 }}>{props.candidate.kind === "generate_full" ? "Generated candidate" : "Regenerated candidate"}</h3><span className="demo-badge">For review</span></div>
    <textarea aria-label="Generated candidate section" rows={10} readOnly style={{ marginTop: 10 }} value={props.candidateBody} />
    {props.candidate.model_id === "mock-proposal-v1" ? <small>Mock preview</small> : null}
    {presentation.explanation ? <p className="form-hint">{presentation.explanation}</p> : null}
    {presentation.label ? <p className="tiny muted">{presentation.label}</p> : null}
    <div className="demo-actions">{presentation.canDiscard ? <button type="button" className="quiet-button" onClick={props.onDiscard}>Discard</button> : null}{presentation.actionable ? <button type="button" className="primary-button" disabled={props.blocked || props.dirty} onClick={props.onAccept}>{props.candidate.kind === "generate_full" ? "Accept generated proposal" : "Accept section"}</button> : null}</div>
  </div>;
}
