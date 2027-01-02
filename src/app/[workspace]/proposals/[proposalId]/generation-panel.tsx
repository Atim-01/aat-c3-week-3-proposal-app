"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProposalDocument } from "@/lib/db/database.types";
import { generationFailureMessage, generationProgressMessage, isGenerationBusy } from "@/lib/proposals/generation-progress";
import { editorSourcesPanel, type EvidenceSource, type SourceFile } from "@/lib/files/sources";
import { formatCanonicalCommercial } from "@/lib/proposals/commercial-presentation";
import { formatCanonicalTerms, formatCanonicalTimeline } from "@/lib/proposals/canonical-sections";
import { attentionItems, type AttentionAction } from "@/lib/proposals/attention";
import type { CommercialExtraction } from "@/lib/proposals/commercial-extract";

type Lease = { token: string; instanceId: string; fence: number; ownerEpoch: number; revision: number } | null;
type Candidate = { id: string; kind: string; section_key: string | null; state: string; document: ProposalDocument; gaps: { field: string; kind: string; severity: string; message: string }[]; warnings: string[]; base_revision: number; created_at: string; model_id: string | null; evidence_sources?: EvidenceSource[] | null };
type Operation = { id: string; kind: string; section_key: string | null; status: string; provider_mode: string; model_id: string | null; last_error_code: string | null; candidate_id?: string | null; created_at: string; completed_at: string | null };
type SectionVersion = { sectionKey: string; versionNo: number; body: string; origin: string; instruction: string };
type SectionMessage = { id: string; sectionKey: string; role: "user" | "assistant"; body: string; sectionVersionNo: number | null };
type Selection = { sectionKey: string; selectedVersionNo: number };
const sectionLabels: Record<string, string> = { executive_summary: "Executive summary", objectives: "Objectives", solution: "Solution", scope: "Scope", deliverables: "Deliverables", timeline: "Timeline", investment: "Investment", assumptions: "Assumptions", terms: "Terms", next_steps: "Next steps" };
const navOrder = ["executive_summary", "objectives", "solution", "scope", "deliverables", "timeline", "investment", "assumptions", "terms", "next_steps"] as const;
const canonicalKeys = new Set(["timeline", "investment", "terms"]);
const narrativeKeys = new Set(["executive_summary", "objectives", "solution", "scope", "deliverables", "assumptions", "next_steps"]);
const commercialKeys = new Set(["investment", "terms"]);

export function GenerationPanel(props: { orgId: string; proposalId: string; versionId: string; initialDocument: ProposalDocument; revision: number; lease: Lease; leaseActive: boolean; disabled: boolean; files?: SourceFile[]; gaps?: { field?: string; message: string }[]; intake?: Record<string, unknown>; commercial?: Record<string, unknown>; onRevision(revision: number): void; onUnsavedChange(value: boolean): void; onDocumentChange?(document: ProposalDocument): void; onOpenIntake?: (step?: number) => void }) {
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}`;
  const document = props.initialDocument;
  const [operations, setOperations] = useState<Operation[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [versions, setVersions] = useState<SectionVersion[]>([]);
  const [messages, setMessages] = useState<SectionMessage[]>([]);
  const [selections, setSelections] = useState<Selection[]>([]);
  const [sectionKey, setSectionKey] = useState<string>("executive_summary");
  const [viewing, setViewing] = useState<Record<string, number>>({});
  const [instruction, setInstruction] = useState("");
  const [status, setStatus] = useState("");
  const lastRevision = useRef(props.revision);
  const operationsRef = useRef<Operation[]>([]);
  const generateLock = useRef(false);
  const recordedCandidates = useRef(new Set<string>());
  const [generateStarting, setGenerateStarting] = useState(false);
  const [extractionConflicts, setExtractionConflicts] = useState<{ field: string; message: string }[]>([]);
  useEffect(() => { lastRevision.current = props.revision; }, [props.revision]);
  const notifyUnsaved = props.onUnsavedChange;
  useEffect(() => { notifyUnsaved(false); }, [notifyUnsaved]);

  const loadConversation = useCallback(async () => {
    const response = await fetch(`${endpoint}/sections/conversation`, { cache: "no-store" }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (!response?.ok || !data) return;
    setVersions(Array.isArray(data.versions) ? data.versions : []);
    setMessages(Array.isArray(data.messages) ? data.messages : []);
    setSelections(Array.isArray(data.selections) ? data.selections : []);
  }, [endpoint]);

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
        props.onDocumentChange?.({ schemaVersion: "proposal-v1", sections: [] }); setStatus("Authorized proposal access ended. Confidential proposal text was cleared."); return;
      }
      setStatus(access?.ok ? "Generation history could not be loaded. Saved proposal text remains available. Retry in a moment." : "Generation history could not be confirmed. Saved proposal text remains in this tab.");
      return;
    }
    if (!response.ok) { setStatus("Generation history is temporarily unavailable."); return; }
    const data = await response.json().catch(() => null);
    if (data && Array.isArray(data.operations) && Array.isArray(data.candidates)) { operationsRef.current = data.operations; setOperations(data.operations); setCandidates(data.candidates); }
    await loadConversation();
    const extractionResponse = await fetch(`${endpoint}/commercial-extraction`, { cache: "no-store" }).catch(() => null);
    const extractionData = await extractionResponse?.json().catch(() => null);
    const extraction = extractionData?.extraction as CommercialExtraction | undefined;
    setExtractionConflicts(Array.isArray(extraction?.conflicts) ? extraction.conflicts : []);
  }, [endpoint, loadConversation, props.onDocumentChange]);

  useEffect(() => { const initial = window.setTimeout(() => void load(), 0); const timer = window.setInterval(() => { if (operationsRef.current.some((item) => isGenerationBusy(item.status))) void load(); }, 1500); return () => { window.clearTimeout(initial); window.clearInterval(timer); }; }, [load]);

  async function refreshDocument() {
    const latest = await fetch(endpoint, { cache: "no-store" }).then((res) => res.ok ? res.json() : null).catch(() => null);
    if (latest?.version?.proposal_document) {
      props.onDocumentChange?.(latest.version.proposal_document as ProposalDocument);
    }
  }

  const persistRevision = useCallback(async (candidate: Candidate) => {
    const lease = props.lease;
    if (!lease || recordedCandidates.current.has(candidate.id) || candidate.kind !== "regenerate_section" || !candidate.section_key) return;
    const body = candidate.document.sections.find((section) => section.key === candidate.section_key)?.body ?? "";
    if (!body.trim()) return;
    recordedCandidates.current.add(candidate.id);
    const response = await fetch(`${endpoint}/sections/conversation`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch, action: "revision", sectionKey: candidate.section_key, body, instruction: "", candidateId: candidate.id }) }).catch(() => null);
    if (!response?.ok) { recordedCandidates.current.delete(candidate.id); return; }
    await fetch(`${endpoint}/candidates/${candidate.id}`, { method: "DELETE" }).catch(() => null);
    await loadConversation();
  }, [endpoint, loadConversation, props.lease, props.versionId]);

  useEffect(() => {
    const pending = candidates.find((candidate) => candidate.kind === "regenerate_section" && (candidate.state === "pending" || candidate.state === "stale"));
    if (!pending || !props.leaseActive || !props.lease) return;
    const timer = window.setTimeout(() => { void persistRevision(pending); }, 0);
    return () => window.clearTimeout(timer);
  }, [candidates, persistRevision, props.lease, props.leaseActive]);

  async function generate(kind: "generate_full" | "regenerate_section", requestText = "") {
    const lease = props.lease;
    if (generateLock.current || generateStarting || operationsRef.current.some((operation) => isGenerationBusy(operation.status) || operation.status === "unknown")) { setStatus(operationsRef.current.some((operation) => operation.status === "unknown") ? "The previous generation result could not be confirmed. Check the status before trying again." : "A generation operation is already running. Wait for it to finish before starting another."); return; }
    if (!lease || !props.leaseActive || props.disabled) { setStatus("Confirm editing access before asking AI to make a change."); return; }
    if (kind === "regenerate_section" && canonicalKeys.has(sectionKey)) { setStatus("Timeline, investment and terms come from confirmed intake details. Edit them in intake."); return; }
    if (kind === "regenerate_section" && !requestText.trim()) { setStatus("Describe the change you want in this section."); return; }
    generateLock.current = true; setGenerateStarting(true);
    try {
      if (kind === "regenerate_section") {
        await fetch(`${endpoint}/sections/conversation`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch, action: "message", sectionKey, role: "user", body: requestText.trim() }) }).catch(() => null);
      }
      const response = await fetch(`${endpoint}/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch, expectedRevision: lastRevision.current, requestKey: crypto.randomUUID(), kind, sectionKey: kind === "regenerate_section" ? sectionKey : undefined, editorialInstruction: requestText.trim() }) }).catch(() => null);
      const data = await response?.json().catch(() => ({}));
      if (!response?.ok) { setStatus(data?.error ?? "Generation could not be queued. No proposal content was changed."); return; }
      setInstruction(""); setStatus(`${generationProgressMessage(String(data.status ?? "queued"))}. Review the new version before using it.`); await load();
    } finally { generateLock.current = false; setGenerateStarting(false); }
  }

  async function applyVersion(section: string, versionNo: number) {
    const lease = props.lease;
    if (!lease || !props.leaseActive || props.disabled) { setStatus("Confirm editing access before selecting a section version."); return; }
    const response = await fetch(`${endpoint}/sections/conversation`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch, expectedRevision: lastRevision.current, action: "select", sectionKey: section, sectionVersionNo: versionNo }) }).catch(() => null);
    const data = await response?.json().catch(() => ({}));
    if (!response?.ok) { setStatus(data?.error ?? "That section version could not be applied."); await load(); return; }
    lastRevision.current = data.revision; props.onRevision(data.revision); setViewing((current) => ({ ...current, [section]: versionNo }));
    setStatus(`Using version ${versionNo} for ${sectionLabels[section]}. Other sections were left unchanged.`);
    await refreshDocument(); await loadConversation();
  }

  const currentSections = useMemo(() => new Map(document.sections.map((section) => [section.key, section.body])), [document]);
  const busy = generateStarting || operations.some((operation) => isGenerationBusy(operation.status));
  const unresolvedUnknown = operations.some((operation) => operation.status === "unknown");
  const blocked = props.disabled || !props.leaseActive || !props.lease;
  const selectedCanonical = sectionKey === "timeline";
  const selectedCommercial = commercialKeys.has(sectionKey);
  const sectionVersions = versions.filter((item) => item.sectionKey === sectionKey);
  const selectedVersionNo = selections.find((item) => item.sectionKey === sectionKey)?.selectedVersionNo ?? null;
  const viewingNo = viewing[sectionKey] ?? selectedVersionNo ?? sectionVersions.at(-1)?.versionNo ?? 1;
  const viewingVersion = sectionVersions.find((item) => item.versionNo === viewingNo);
  const pendingFull = candidates.find((candidate) => candidate.kind === "generate_full" && (candidate.state === "pending" || candidate.state === "stale"));
  const canonicalBody = sectionKey === "timeline" ? formatCanonicalTimeline(String(props.intake?.proposed_timeline ?? "")) : sectionKey === "investment" ? formatCanonicalCommercial(props.commercial ?? {}, String(props.intake?.estimated_pricing ?? "")) : sectionKey === "terms" ? formatCanonicalTerms(props.commercial) : "";
  const viewingOtherVersion = Boolean(viewingVersion && selectedVersionNo != null && selectedVersionNo !== viewingVersion.versionNo);
  const selectedBody = viewingOtherVersion
    ? viewingVersion!.body
    : selectedCommercial
      ? canonicalBody
      : viewingVersion?.body ?? currentSections.get(sectionKey) ?? pendingFull?.document.sections.find((section) => section.key === sectionKey)?.body ?? (selectedCanonical ? canonicalBody : "");
  const selectedCount = navOrder.filter((key) => selections.some((item) => item.sectionKey === key)).length;
  const sourceDocuments = editorSourcesPanel(props.files ?? [], candidates);
  const hasSections = navOrder.some((key) => Boolean(currentSections.get(key)?.trim() || versions.some((item) => item.sectionKey === key) || pendingFull?.document.sections.some((section) => section.key === key)));
  const attention = attentionItems({ gaps: pendingFull?.gaps ?? props.gaps, warnings: pendingFull?.warnings, commercial: props.commercial, intake: props.intake, extractionConflicts, extractionReady: extractionConflicts.length === 0 });
  const sectionMessages = messages.filter((item) => item.sectionKey === sectionKey);

  function openAttention(action: AttentionAction) {
    if (action === "pricing" || action === "terms" || action === "timeline") props.onOpenIntake?.(3);
    else if (action === "sources") props.onOpenIntake?.(4);
    else props.onOpenIntake?.(1);
  }

  return <section className="editor-workspace" aria-labelledby="generation-title">
    <h2 id="generation-title" className="sr-only">Proposal editor</h2>
    {status ? <p className="form-hint" role="status" aria-live="polite">{status}</p> : null}
    {busy && <div className="demo-alert info" role="status">{generationProgressMessage(operations.find((operation) => isGenerationBusy(operation.status))?.status)}</div>}
    {(operations[0]?.status === "failed" || operations[0]?.status === "unknown" || operations[0]?.status === "stale") && <div className="demo-alert error">{generationFailureMessage(operations[0])}</div>}
    <p className="form-hint">{selectedCount} of 10 sections selected. Choosing a section version is separate from independent proposal approval.</p>
    <div className="editorgrid">
      <section className="demo-panel">
        <h3>Proposal sections</h3>
        <div className="section-list">{navOrder.map((key) => {
          const chosen = selections.some((item) => item.sectionKey === key);
          return <button key={key} type="button" className={sectionKey === key ? "active" : ""} onClick={() => setSectionKey(key)}><span>{sectionLabels[key]}</span>{chosen ? <span className="section-check" aria-label="Selected">✓</span> : <span className="dot" />}</button>;
        })}</div>
      </section>
      <section className="demo-panel editor-main">
        <div className="demo-between">
          <div><span className="labeltop">{selectedCanonical ? "Intake timeline" : viewingVersion ? `Version ${viewingNo}${selectedVersionNo === viewingNo ? " · currently selected" : ""}` : "Proposal section"}</span><h2 style={{ fontSize: 20, margin: 0 }}>{sectionLabels[sectionKey]}</h2></div>
          <div className="editor-toolbar">
            {!hasSections ? <button type="button" className="primary-button" disabled={blocked || busy || unresolvedUnknown} onClick={() => void generate("generate_full")}>Generate proposal</button> : null}
          </div>
        </div>
        {!hasSections && !selectedCanonical && !selectedCommercial ? <div className="demo-empty" style={{ marginTop: 18 }}><p>Generate a proposal from your completed intake. Each section will appear as Version 1 for review.</p></div> : <>
          {sectionVersions.length ? <div className="version-switcher">{sectionVersions.map((item) => <button key={item.versionNo} type="button" className={viewingNo === item.versionNo ? "is-active" : ""} onClick={() => setViewing((current) => ({ ...current, [sectionKey]: item.versionNo }))}>Version {item.versionNo}{selectedVersionNo === item.versionNo ? " · selected" : ""}</button>)}</div> : null}
          {selectedBody || selectedCanonical || selectedCommercial ? <div className="demo-field"><label htmlFor="editor-body">{sectionLabels[sectionKey]}</label><textarea id="editor-body" rows={10} readOnly value={selectedBody} />{selectedCanonical || selectedCommercial ? <p className="tiny muted" style={{ marginTop: 8 }}>Edit these details in intake. <button type="button" className="demo-link" onClick={() => props.onOpenIntake?.(3)}>Open intake →</button></p> : null}</div> : null}
          {viewingVersion && selectedVersionNo !== viewingVersion.versionNo ? <div className="demo-actions"><button type="button" className="primary-button" disabled={blocked} onClick={() => void applyVersion(sectionKey, viewingVersion.versionNo)}>Use this version</button></div> : null}
          {sectionMessages.length ? <div className="section-thread">{sectionMessages.map((item) => <article key={item.id} className={`thread-${item.role}`}><strong>{item.role === "user" ? "You" : "AI"}</strong><p>{item.body}</p>{item.role === "assistant" && item.sectionVersionNo ? <button type="button" className="quiet-button" disabled={blocked || selectedVersionNo === item.sectionVersionNo} onClick={() => void applyVersion(sectionKey, item.sectionVersionNo!)}>{selectedVersionNo === item.sectionVersionNo ? "Currently selected" : "Use this version"}</button> : null}</article>)}</div> : null}
          {!selectedCanonical && narrativeKeys.has(sectionKey) ? <form className="section-ask" onSubmit={(event) => { event.preventDefault(); void generate("regenerate_section", instruction); }}><label htmlFor="section-ask">Ask AI to make a change...</label><textarea id="section-ask" rows={2} maxLength={2000} placeholder="Ask AI to make a change..." value={instruction} disabled={blocked || busy || unresolvedUnknown} onChange={(event) => setInstruction(event.target.value)} /><button type="submit" className="primary-button" disabled={blocked || busy || unresolvedUnknown || !instruction.trim()}>Send</button></form> : null}
        </>}
      </section>
      <aside className="demo-panel sources editor-context">
        <h3>Sources</h3>
        {sourceDocuments.length ? sourceDocuments.map((file) => <div className="source-row" key={file.id}><strong>{file.name}</strong><div className="tiny muted">{pendingFull || hasSections ? "Generation source" : "Included supporting document"}</div></div>) : <div className="demo-empty tiny" style={{ padding: 13 }}>No supporting documents included.</div>}
        {attention.length ? <div className="attention-list"><h3>Needs your attention</h3>{attention.map((item) => <div className="attention-item" key={item.id}><strong>{item.title}</strong><p>{item.detail}</p><button type="button" className="demo-link" onClick={() => openAttention(item.action)}>{item.actionLabel}</button></div>)}</div> : null}
        <h3 style={{ marginTop: 20 }}>Generation activity</h3>
        {operations.length ? operations.slice(0, 4).map((operation) => <div className="source-row" key={operation.id}><strong>{operation.kind === "generate_full" ? "Full proposal" : `Section: ${sectionLabels[operation.section_key ?? ""] ?? operation.section_key}`}</strong><div className="tiny muted">{operation.provider_mode === "mock" ? "Mock preview" : operation.provider_mode}</div><span className={`demo-badge ${operation.status === "succeeded" || operation.status === "accepted" ? "green" : operation.status === "failed" || operation.status === "unknown" ? "red" : ""}`}>{operation.status}</span></div>) : <div className="demo-empty tiny" style={{ padding: 13 }}>No generation activity yet.</div>}
      </aside>
    </div>
  </section>;
}
