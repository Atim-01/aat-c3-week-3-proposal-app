"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProposalDocument } from "@/lib/db/database.types";
import { generationFailureMessage, generationProgressMessage, isGenerationBusy } from "@/lib/proposals/generation-progress";
import { editorSourcesPanel, type EvidenceSource, type SourceFile } from "@/lib/files/sources";
import { formatCanonicalTimeline } from "@/lib/proposals/canonical-sections";
import { FormattedText, SectionContent } from "./section-content";
import { PromptComposer } from "./prompt-composer";
import { revealElement } from "./reveal";
import { attentionItems, openAttentionItems, type AttentionItem } from "@/lib/proposals/attention";
import type { CommercialExtraction } from "@/lib/proposals/commercial-extract";
import { nextOutstanding, parseRevisionContext, revisionCounts, revisionStatus, type RevisionContext, type RevisionStatus } from "@/lib/proposals/section-review";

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
const REVISION_STATES: Record<RevisionStatus, { dot: string; mark: string; badge: string; label: string }> = {
  accepted: { dot: "good", mark: "✓", badge: "green", label: "Accepted" },
  changes_requested: { dot: "changes", mark: "!", badge: "amber", label: "Changes requested" },
  addressed: { dot: "addressed", mark: "✓", badge: "", label: "Addressed" },
  pending: { dot: "pending", mark: "○", badge: "gray", label: "Pending" },
};

export function GenerationPanel(props: { orgId: string; proposalId: string; versionId: string; initialDocument: ProposalDocument; revision: number; lease: Lease; leaseActive: boolean; disabled: boolean; files?: SourceFile[]; gaps?: { field?: string; kind?: string; message: string }[]; intake?: Record<string, unknown>; commercial?: Record<string, unknown>; onRevision(revision: number): void; onUnsavedChange(value: boolean): void; onDocumentChange?(document: ProposalDocument): void; onOpenIntake?: (step?: number, field?: string) => void; acknowledged?: Record<string, string>; onAcknowledged?: (value: Record<string, string>) => void }) {
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}`;
  const document = props.initialDocument;
  const [operations, setOperations] = useState<Operation[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [versions, setVersions] = useState<SectionVersion[]>([]);
  const [messages, setMessages] = useState<SectionMessage[]>([]);
  const [selections, setSelections] = useState<Selection[]>([]);
  const [revisionContext, setRevisionContext] = useState<RevisionContext | null>(null);
  const [addressing, setAddressing] = useState(false);
  const [sectionKey, setSectionKey] = useState<string>("executive_summary");
  const [viewing, setViewing] = useState<Record<string, number>>({});
  const [instruction, setInstruction] = useState("");
  const [status, setStatus] = useState("");
  const lastRevision = useRef(props.revision);
  const operationsRef = useRef<Operation[]>([]);
  const generateLock = useRef(false);
  const recordedCandidates = useRef(new Set<string>());
  const [generateStarting, setGenerateStarting] = useState(false);
  const [keeping, setKeeping] = useState("");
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
    setRevisionContext(parseRevisionContext(data.revision));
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

  // Saved pricing refreshes Investment and Terms outside this panel, so reload their versions when the document changes.
  const shownDocument = useRef(document);
  useEffect(() => {
    if (shownDocument.current === document) return;
    shownDocument.current = document;
    const timer = window.setTimeout(() => void loadConversation(), 0);
    return () => window.clearTimeout(timer);
  }, [document, loadConversation]);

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
  const viewingOtherVersion = Boolean(viewingVersion && selectedVersionNo != null && selectedVersionNo !== viewingVersion.versionNo);
  const savedBody = currentSections.get(sectionKey) ?? "";
  const selectedBody = viewingOtherVersion || !selectedCommercial
    ? viewingVersion?.body ?? (savedBody || pendingFull?.document.sections.find((section) => section.key === sectionKey)?.body) ?? (selectedCanonical ? formatCanonicalTimeline(String(props.intake?.proposed_timeline ?? "")) : "")
    : savedBody;
  const selectedCount = navOrder.filter((key) => selections.some((item) => item.sectionKey === key)).length;
  const sourceDocuments = editorSourcesPanel(props.files ?? [], candidates);
  const hasSections = navOrder.some((key) => Boolean(currentSections.get(key)?.trim() || versions.some((item) => item.sectionKey === key) || pendingFull?.document.sections.some((section) => section.key === key)));
  const attention = openAttentionItems(attentionItems({ gaps: pendingFull?.gaps ?? props.gaps, warnings: pendingFull?.warnings, commercial: props.commercial, intake: props.intake, sections: navOrder.map((key) => ({ key, body: currentSections.get(key) ?? pendingFull?.document.sections.find((section) => section.key === key)?.body ?? "" })), extractionConflicts, extractionReady: extractionConflicts.length === 0 }), props.acknowledged ?? {});
  const sectionMessages = messages.filter((item) => item.sectionKey === sectionKey);

  const revisionSection = revisionContext?.sections.find((item) => item.section === sectionKey);
  const counts = revisionContext ? revisionCounts(revisionContext) : null;
  const requestStatus = revisionSection?.decision === "changes_requested" ? revisionStatus(revisionSection) : null;
  const outstanding = revisionContext ? nextOutstanding(revisionContext, sectionKey) : null;

  function openSection(key: string) {
    // Prefilled feedback belongs to the section it was written for.
    if (key !== sectionKey && revisionSection?.feedback && instruction === revisionSection.feedback) setInstruction("");
    setSectionKey(key);
  }

  function prefillFeedback(feedback: string) {
    setInstruction((current) => current.trim() && !current.includes(feedback) ? `${current.trim()}\n${feedback}`.slice(0, 2000) : feedback);
    revealElement(".composer textarea");
  }

  async function setAddressed(addressed: boolean) {
    const lease = props.lease;
    if (!lease || blocked || addressing) return;
    setAddressing(true);
    try {
      const response = await fetch(`${endpoint}/sections/conversation`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch, action: "address", sectionKey, addressed }) }).catch(() => null);
      const data = await response?.json().catch(() => null);
      const next = response?.ok ? parseRevisionContext(data?.revision) : null;
      if (!next) { setStatus(data?.error ?? "The change request could not be updated. Try again."); return; }
      setRevisionContext(next); setStatus(`${sectionLabels[sectionKey]}: ${addressed ? "marked as addressed" : "change request reopened"}.`);
    } finally { setAddressing(false); }
  }

  function openAttention({ target }: AttentionItem) {
    if ("section" in target) { openSection(target.section); revealElement(".section-document"); }
    else props.onOpenIntake?.(target.step, target.field);
  }

  async function keepAttention(item: AttentionItem) {
    const lease = props.lease;
    if (!lease || !props.leaseActive || keeping) return;
    setKeeping(item.id);
    try {
      const response = await fetch(`${endpoint}/attention`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch, warningId: item.id, fingerprint: item.fingerprint }) }).catch(() => null);
      const data = await response?.json().catch(() => null);
      if (!response?.ok || !data?.acknowledged) { setStatus(data?.error ?? "The warning could not be updated. Try again."); return; }
      props.onAcknowledged?.(data.acknowledged as Record<string, string>);
    } finally { setKeeping(""); }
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
        {counts ? <div className="revision-counts">{(Object.keys(REVISION_STATES) as RevisionStatus[]).map((state) => <span key={state} className={`demo-badge ${REVISION_STATES[state].badge}`}>{counts[state]} {REVISION_STATES[state].label.toLowerCase()}</span>)}</div> : null}
        <div className="section-list">{navOrder.map((key) => {
          const chosen = selections.some((item) => item.sectionKey === key);
          const revised = revisionContext?.sections.find((item) => item.section === key);
          const state = revised ? revisionStatus(revised) : null;
          return <button key={key} type="button" className={`${sectionKey === key ? "active" : ""}${state === "changes_requested" ? " needs-changes" : ""}`} onClick={() => openSection(key)}><span>{sectionLabels[key]}</span>{state ? <span className={`review-dot ${REVISION_STATES[state].dot}`} role="img" aria-label={REVISION_STATES[state].label} title={REVISION_STATES[state].label}>{REVISION_STATES[state].mark}</span> : chosen ? <span className="section-check" aria-label="Selected">✓</span> : <span className="dot" />}</button>;
        })}</div>
      </section>
      <section className="demo-panel editor-main">
        <div className="demo-between">
          <h2 className="editor-title">{sectionLabels[sectionKey]}</h2>
          <div className="editor-toolbar">
            {!hasSections ? <button type="button" className="primary-button" disabled={blocked || busy || unresolvedUnknown} onClick={() => void generate("generate_full")}>Generate proposal</button> : null}
          </div>
        </div>
        {!hasSections && !selectedCanonical && !selectedCommercial ? <div className="demo-empty" style={{ marginTop: 18 }}><p>Generate a proposal from your completed intake. Each section will appear as Version 1 for review.</p></div> : <>
          {sectionVersions.length ? <div className="version-switcher" role="group" aria-label="Section versions">{sectionVersions.map((item) => <button key={item.versionNo} type="button" aria-pressed={viewingNo === item.versionNo} className={viewingNo === item.versionNo ? "is-active" : ""} onClick={() => setViewing((current) => ({ ...current, [sectionKey]: item.versionNo }))}>Version {item.versionNo}{selectedVersionNo === item.versionNo ? <span aria-label="in use"> ✓</span> : null}</button>)}</div> : null}
          <div className="section-document">{viewingOtherVersion && selectedCommercial ? <FormattedText body={selectedBody} /> : <SectionContent sectionKey={sectionKey} body={selectedBody} commercial={props.commercial} />}</div>
          {selectedCanonical || selectedCommercial ? <p className="tiny muted">These details come from the intake. <button type="button" className="demo-link" onClick={() => props.onOpenIntake?.(3)}>Edit in intake</button></p> : null}
          {viewingVersion && selectedVersionNo !== viewingVersion.versionNo ? <div className="demo-actions"><button type="button" className="primary-button" disabled={blocked} onClick={() => void applyVersion(sectionKey, viewingVersion.versionNo)}>Use this version</button></div> : null}
          {sectionMessages.length ? <div className="chat-thread" aria-live="polite">{sectionMessages.map((item) => item.role === "user"
            ? <div key={item.id} className="chat-user"><span className="sr-only">You: </span>{item.body}</div>
            : <div key={item.id} className="chat-ai"><span className="chat-avatar" aria-hidden="true">✦</span><div><span className="sr-only">AI: </span>{item.sectionVersionNo === viewingNo ? <p className="chat-note">Here is the revised section, shown above.</p> : <FormattedText body={item.body} />}{item.sectionVersionNo ? <div className="chat-actions">{selectedVersionNo === item.sectionVersionNo ? <span className="tiny muted">✓ In use</span> : <button type="button" className="demo-link" disabled={blocked} onClick={() => void applyVersion(sectionKey, item.sectionVersionNo!)}>Use this version</button>}</div> : null}</div></div>)}
            {operations.some((operation) => isGenerationBusy(operation.status) && operation.kind === "regenerate_section" && operation.section_key === sectionKey) ? <div className="chat-ai"><span className="chat-avatar" aria-hidden="true">✦</span><p className="chat-note">Writing a revision…</p></div> : null}</div> : null}
          {narrativeKeys.has(sectionKey) ? <PromptComposer value={instruction} disabled={blocked || unresolvedUnknown} busy={busy} onChange={setInstruction} onSend={() => void generate("regenerate_section", instruction)} /> : null}
        </>}
      </section>
      <aside className="demo-panel sources editor-context">
        {revisionContext ? <div className="change-request">
          <div className="demo-between"><h3>Reviewer feedback</h3>{revisionSection ? <span className={`demo-badge ${REVISION_STATES[revisionStatus(revisionSection)].badge}`}>{REVISION_STATES[revisionStatus(revisionSection)].label}</span> : null}</div>
          {revisionSection && requestStatus ? <>
            <p className="tiny muted">{revisionContext.reviewerName} · Version {revisionContext.previousVersionNo}</p>
            <p className="change-request-text">{revisionSection.feedback}</p>
            <div className="demo-actions stack">
              {narrativeKeys.has(sectionKey) ? <button type="button" className="quiet-button" disabled={blocked || busy} onClick={() => prefillFeedback(revisionSection.feedback)}>Use feedback in AI chat</button> : null}
              {requestStatus === "addressed"
                ? <button type="button" className="quiet-button" disabled={blocked || addressing} onClick={() => void setAddressed(false)}>Reopen request</button>
                : <button type="button" className="primary-button" disabled={blocked || addressing || !revisionSection.changed} onClick={() => void setAddressed(true)}>Mark as addressed</button>}
            </div>
            {requestStatus !== "addressed" && !revisionSection.changed ? <p className="form-hint">{narrativeKeys.has(sectionKey) ? "Select a revised version to mark this as addressed." : "Update these details in the intake to mark this as addressed."}</p> : null}
          </> : revisionSection?.decision === "accepted" ? <p className="tiny muted">{revisionSection.changed ? `Changed since it was accepted in version ${revisionSection.acceptedIn}, so it needs a new review.` : `Accepted in version ${revisionSection.acceptedIn}. It stays accepted unless you change it.`}</p>
            : <p className="tiny muted">No change was requested for this section. It still needs review.</p>}
          {revisionContext.decision !== "approved" && revisionContext.reason ? <details><summary>Overall feedback</summary><p className="change-request-text">{revisionContext.reason}</p></details> : null}
          {outstanding ? <button type="button" className="demo-link" onClick={() => openSection(outstanding)}>Next change request: {sectionLabels[outstanding]} →</button> : counts && counts.changes_requested === 0 && counts.addressed > 0 ? <p className="tiny muted">All change requests are addressed. You can resubmit from Review.</p> : null}
        </div> : null}
        <details className="editor-sources" key={revisionContext ? "revision" : "first"} open={!revisionContext}><summary>Sources ({sourceDocuments.length})</summary>
        {sourceDocuments.length ? sourceDocuments.map((file) => <div className="source-row" key={file.id}><strong>{file.name}</strong><div className="tiny muted">{pendingFull || hasSections ? "Generation source" : "Included supporting document"}</div></div>) : <div className="demo-empty tiny" style={{ padding: 13 }}>No supporting documents included.</div>}</details>
        {attention.length ? <div className="attention-list"><h3>Needs your attention</h3>{attention.map((item) => <div className="attention-item" key={item.id}><strong>{item.title}</strong><p>{item.detail}</p><div className="attention-actions"><button type="button" className="attention-action" onClick={() => openAttention(item)}>{props.leaseActive ? item.actionLabel : item.actionLabel.replace(/^Edit/, "View")}</button>{item.required ? <span className="tiny muted">Must be resolved before submission</span> : <button type="button" className="attention-action is-keep" aria-label={`${item.keepLabel}: ${item.title}`} disabled={blocked || Boolean(keeping)} onClick={() => void keepAttention(item)}>{item.keepLabel}</button>}</div></div>)}</div> : null}
        <h3 style={{ marginTop: 20 }}>Generation activity</h3>
        {operations.length ? operations.slice(0, 4).map((operation) => <div className="source-row" key={operation.id}><strong>{operation.kind === "generate_full" ? "Full proposal" : `Section: ${sectionLabels[operation.section_key ?? ""] ?? operation.section_key}`}</strong><div className="tiny muted">{operation.provider_mode === "mock" ? "Mock preview" : operation.provider_mode}</div><span className={`demo-badge ${operation.status === "succeeded" || operation.status === "accepted" ? "green" : operation.status === "failed" || operation.status === "unknown" ? "red" : ""}`}>{operation.status}</span></div>) : <div className="demo-empty tiny" style={{ padding: 13 }}>No generation activity yet.</div>}
      </aside>
    </div>
  </section>;
}
