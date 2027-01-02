"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { decideDraftRecovery } from "@/lib/proposals/recovery";
import { sameDraftSnapshot } from "@/lib/proposals/editor-state";
import { GenerationPanel } from "./generation-panel";
import { SubmissionPanel } from "./submission-panel";
import { DeliveryPreferencesPanel } from "./delivery-preferences-panel";
import { IntakeWizard } from "./intake-wizard";
import { AppDialog } from "@/components/app-dialog";
import { useConfirm } from "@/components/confirm-dialog";
import { BasketIcon } from "@/components/action-icons";
import { DuplicateProposalButton } from "../duplicate-proposal-dialog";
import { proposalReference, statusLabel, normalizeIntake, type IntakeRecord } from "@/lib/intake/fields";
import { canOpenIntakeStep, completedIntakeSteps, firstInvalidIntakeStep, intakeStepIsValid, validateIntakeStep, type IntakeStepIssue } from "@/lib/intake/steps";
import { canRetryGeneration, generationFailureMessage, generationStageIndex, intakeGenerationPhase, isGenerationBusy, latestFullGeneration, shouldRecoverIntakeGeneration, type GenerationCandidateView, type GenerationOperationView } from "@/lib/proposals/generation-progress";
import type { ProposalDocument } from "@/lib/db/database.types";
import { occupyingAttachmentCount } from "@/lib/files/limits";
import { hashFileSha256 } from "@/lib/files/hash";
import { classifyUploadIssue, fileContentIssue, issueFromServerError } from "@/lib/files/upload-issues";
import { type UploadRejection } from "./upload-error-modal";
import { ProposalDocumentPreview, statusBadgeClass } from "./proposal-preview";
import { resolvedClientContactName, resolvedSalespersonName, shouldPrefillClientContact } from "@/lib/proposals/identity";
import type { ProposalDocument as LiveDocument } from "@/lib/db/database.types";
import { ProposalHistoryView } from "./history-view";
import { DemoIcon } from "./demo-icons";
import { revealElement } from "./reveal";
type FileRow = { id: string; original_name: string; state: string; extraction_error: string | null; byte_size: number; include_in_generation?: boolean; downloadable?: boolean; retryable?: boolean; sha256?: string | null };
type Intake = IntakeRecord;
type WorkspaceTab = "intake" | "editor" | "review" | "delivery" | "history";
type Commercial = Record<string, unknown>;
type Lease = { token: string; instanceId: string; fence: number; ownerEpoch: number; revision: number };
type SaveState = "clean" | "dirty" | "saving" | "uncertain" | "conflict" | "invalid";
type LeaseAccess = "none" | "active" | "uncertain";
type RetainedLease = { lease: Lease; timer: ReturnType<typeof setTimeout> | null };
const retainedDraftLeases = new Map<string, RetainedLease>();
function draftLeaseKey(orgId: string, proposalId: string, versionId: string) { return `${orgId}:${proposalId}:${versionId}`; }
function rememberDraftLease(key: string, lease: Lease) {
  const current = retainedDraftLeases.get(key);
  if (current?.timer) clearTimeout(current.timer);
  retainedDraftLeases.set(key, { lease, timer: null });
}
function forgetDraftLease(key: string) {
  const current = retainedDraftLeases.get(key);
  if (current?.timer) clearTimeout(current.timer);
  retainedDraftLeases.delete(key);
}
function subscribeNetwork(onChange: () => void) { window.addEventListener("online", onChange); window.addEventListener("offline", onChange); return () => { window.removeEventListener("online", onChange); window.removeEventListener("offline", onChange); }; }
function networkSnapshot() { return navigator.onLine; }
function serverNetworkSnapshot() { return true; }
async function boundedFetch(input: RequestInfo | URL, init: RequestInit = {}, timeoutMs = 15_000): Promise<Response | null> {
  const controller = new AbortController(); const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(input, { ...init, signal: controller.signal }); }
  catch { return null; }
  finally { window.clearTimeout(timeout); }
}
function inputCommercial(value: Record<string, unknown>): Commercial {
  const editable = { ...value }; delete editable.subtotal_minor; delete editable.tax_minor; delete editable.total_minor;
  if (Array.isArray(editable.payment_schedule)) {
    editable.payment_schedule = (editable.payment_schedule as Record<string, unknown>[]).map((item) => ({ percent: item.percent, label: item.label }));
  }
  return editable;
}
function normalizedIntake(value: Record<string, unknown>, identity?: { clientContactName?: string; ownerName?: string }): Intake {
  const next = normalizeIntake(value);
  if (shouldPrefillClientContact({ intakeContact: next.client_name, clientContact: identity?.clientContactName, companyName: next.company_name })) next.client_name = identity?.clientContactName ?? next.client_name;
  next.salesperson_name = resolvedSalespersonName({ intakeName: next.salesperson_name, profileName: identity?.ownerName });
  return next;
}
function sameDraft(leftIntake: Intake, leftCommercial: Commercial, rightIntake: Record<string, unknown>, rightCommercial: Record<string, unknown>) {
  return sameDraftSnapshot({ intake: normalizedIntake(leftIntake), commercial: inputCommercial(leftCommercial) }, { intake: normalizedIntake(rightIntake), commercial: inputCommercial(rightCommercial) });
}
export function DraftEditor(props: { orgId: string; proposalId: string; workspace: string; currentUserId: string; ownerId: string; ownerEpoch: number; status: string; versionId: string; versionNo: number; title: string; clientName: string; clientContactName?: string; ownerName: string; reviewerName: string; initialReviewerId?: string; initialTab?: string; initialRevision: number; initialAcknowledged: Record<string, string>; initialIntake: Record<string, unknown>; initialCommercial: Record<string, unknown>; initialDocument: ProposalDocument; members: { user_id: string; email: string; full_name: string; role: string; status: string }[]; canReassign: boolean; canDuplicate: boolean; contactEmail: string; files: FileRow[]; history: unknown; gaps?: { field?: string; kind?: string; message: string }[] }) {
  const identity = useMemo(() => ({ clientContactName: props.clientContactName, ownerName: props.ownerName }), [props.clientContactName, props.ownerName]);
  const [intake, setIntake] = useState<Intake>(() => normalizedIntake(props.initialIntake, identity));
  const [acknowledged, setAcknowledged] = useState(props.initialAcknowledged);
  const [liveDocument, setLiveDocument] = useState<LiveDocument>(props.initialDocument);
  const [commercial, setCommercial] = useState<Commercial>(() => inputCommercial(props.initialCommercial));
  const persistedDraftRef = useRef({ intake: normalizedIntake(props.initialIntake), commercial: inputCommercial(props.initialCommercial), revision: props.initialRevision });
  const [savedIntake, setSavedIntake] = useState<Intake>(() => normalizedIntake(props.initialIntake));
  const [savedCommercial, setSavedCommercial] = useState<Commercial>(() => inputCommercial(props.initialCommercial));
  const [lease, setLease] = useState<Lease | null>(null); const [readOnly, setReadOnly] = useState(props.status !== "draft" || props.ownerId !== props.currentUserId);
  const [message, setMessage] = useState("");
  const [savedAt, setSavedAt] = useState(""); const [revision, setRevision] = useState(props.initialRevision); const [ownerId, setOwnerId] = useState(props.ownerId); const [reassignReason, setReassignReason] = useState("");
  const [files, setFiles] = useState(props.files); const [fileMessage, setFileMessage] = useState(""); const [needsTakeover, setNeedsTakeover] = useState(false); const needsTakeoverRef = useRef(false); const [uploadRejections, setUploadRejections] = useState<UploadRejection[]>([]); const router = useRouter();
  const [tab, setTab] = useState<WorkspaceTab>(["intake", "editor", "review", "delivery", "history"].includes(props.initialTab ?? "") ? props.initialTab as WorkspaceTab : "intake");
  const [intakeStep, setIntakeStep] = useState(1); const [reassignOpen, setReassignOpen] = useState(false); const [archiveOpen, setArchiveOpen] = useState(false); const [archiving, setArchiving] = useState(false);
  const [stepIssues, setStepIssues] = useState<IntakeStepIssue[]>([]); const [attemptedStep, setAttemptedStep] = useState(0); const [supportingStepAcknowledged, setSupportingStepAcknowledged] = useState(false);
  const [generationOperations, setGenerationOperations] = useState<GenerationOperationView[]>([]); const [generationCandidates, setGenerationCandidates] = useState<GenerationCandidateView[]>([]);
  const [generationStarting, setGenerationStarting] = useState(false); const [generationRequestError, setGenerationRequestError] = useState(""); const [generationModalDismissed, setGenerationModalDismissed] = useState(false); const generationLock = useRef(false); const recoveredGeneration = useRef(false); const generationRequestKey = useRef<string | null>(null); const editorAlive = useRef(true);
  const { confirm, confirmDialog, confirming } = useConfirm();
  // Held here so the choice survives leaving and returning to the Review tab.
  const [reviewerId, setReviewerId] = useState(props.initialReviewerId ?? "");
  const [sectionUnsaved, setSectionUnsaved] = useState(false); const sectionUnsavedRef = useRef(false);
  const [saveState, setSaveStateValue] = useState<SaveState>("clean"); const [hasUnsaved, setHasUnsaved] = useState(false); const [leaseAccess, setLeaseAccessValue] = useState<LeaseAccess>("none"); const networkOnline = useSyncExternalStore(subscribeNetwork, networkSnapshot, serverNetworkSnapshot); const [revalidating, setRevalidating] = useState(false); const [recoveryText, setRecoveryText] = useState("");
  const lastActivity = useRef(Date.now()); const editSequence = useRef(0); const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null); const savingRef = useRef(false); const dirtyRef = useRef(false); const leaseRef = useRef<Lease | null>(null); const saveStateRef = useRef<SaveState>("clean"); const leaseAccessRef = useRef<LeaseAccess>("none"); const generationOperationsRef = useRef<GenerationOperationView[]>([]);
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}`;
  const leaseKey = draftLeaseKey(props.orgId, props.proposalId, props.versionId);
  const rememberSaved = useCallback((nextIntake: Intake, nextCommercial: Commercial, nextRevision: number) => {
    persistedDraftRef.current = { intake: nextIntake, commercial: nextCommercial, revision: nextRevision };
    setSavedIntake(nextIntake);
    setSavedCommercial(nextCommercial);
  }, []);
  const setSaveState = useCallback((value: SaveState) => { saveStateRef.current = value; setSaveStateValue(value); }, []);
  const setLeaseAccess = useCallback((value: LeaseAccess) => { leaseAccessRef.current = value; setLeaseAccessValue(value); }, []);
  const markSectionUnsaved = useCallback((value: boolean) => { sectionUnsavedRef.current = value; setSectionUnsaved(value); }, []);
  const markActivity = useCallback(() => { lastActivity.current = Date.now(); }, []);
  const markEdited = useCallback(() => { markActivity(); editSequence.current += 1; dirtyRef.current = true; setHasUnsaved(true); setRecoveryText(""); setSaveState("dirty"); setMessage("Unsaved changes. Autosave is pending."); }, [markActivity, setSaveState]);
  const clearConfidential = useCallback((reason: string) => {
    dirtyRef.current = false; setHasUnsaved(false); editSequence.current += 1; setSaveState("clean"); setRecoveryText(""); setIntake(normalizedIntake(props.initialIntake)); setCommercial(inputCommercial(props.initialCommercial)); setRevision(props.initialRevision);
    rememberSaved(normalizedIntake(props.initialIntake), inputCommercial(props.initialCommercial), props.initialRevision);
    setMessage(`${reason} Authorized draft access ended. Confidential in-memory content was cleared.`); router.refresh();
  }, [props.initialCommercial, props.initialIntake, props.initialRevision, rememberSaved, router, setSaveState]);
  const acquire = useCallback(async (takeover: boolean) => {
    const instanceId = crypto.randomUUID();
    const r = await boundedFetch(`${endpoint}/lease`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId, takeover }) });
    const d = await r?.json().catch(() => ({}));
    if (!r?.ok || !d?.acquired || !d?.token || !d?.fence) { const locked = d?.read_only_reason === "locked-by-another-session"; setLease(null); leaseRef.current = null; forgetDraftLease(leaseKey); setLeaseAccess("none"); setReadOnly(true); needsTakeoverRef.current = locked; setNeedsTakeover(locked); setMessage(locked ? "" : d?.error ?? "Edit access is unavailable. The saved draft remains viewable."); return false; }
    const next = { token: d.token as string, instanceId, fence: d.fence as number, ownerEpoch: d.owner_epoch as number, revision: d.revision as number }; setLease(next); leaseRef.current = next; rememberDraftLease(leaseKey, next); setLeaseAccess("uncertain"); setRevision(next.revision); setReadOnly(true); needsTakeoverRef.current = false; setNeedsTakeover(false); markActivity();
    const latestResponse = await boundedFetch(endpoint, { cache: "no-store" });
    if (!latestResponse) { setLeaseAccess("uncertain"); setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("The lease was acquired, but current authorization and revision could not be verified. Writes remain paused."); return false; }
    if (latestResponse.status === 401 || latestResponse.status === 403 || latestResponse.status === 404) {
      setLease(null); leaseRef.current = null; forgetDraftLease(leaseKey); setLeaseAccess("none"); setReadOnly(true); clearConfidential("The current draft is no longer available."); return false;
    }
    const latest = await latestResponse.json().catch(() => null);
    const proposal = latest?.proposal as Record<string, unknown> | undefined; const version = latest?.version as Record<string, unknown> | undefined;
    if (!latestResponse.ok || !proposal || !version) { setLeaseAccess("uncertain"); setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("The lease was acquired, but current authorization and revision could not be verified. Writes remain paused."); return false; }
    if (proposal.owner_id !== props.currentUserId || proposal.status !== "draft" || proposal.current_version_id !== props.versionId || version.id !== props.versionId || Number(proposal.owner_epoch) !== next.ownerEpoch) {
      setLease(null); leaseRef.current = null; forgetDraftLease(leaseKey); setLeaseAccess("none"); setReadOnly(true); clearConfidential("The assigned draft or owner epoch changed."); return false;
    }
    const latestRevision = Number(version.revision);
    if (!Number.isInteger(latestRevision) || latestRevision < 0) { setLeaseAccess("uncertain"); setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("The current draft revision could not be verified. Writes remain paused."); return false; }
    const latestIntake = normalizedIntake((version.intake ?? {}) as Record<string, unknown>);
    const latestCommercial = inputCommercial((version.commercial ?? {}) as Record<string, unknown>);
    rememberSaved(latestIntake, latestCommercial, latestRevision);
    next.revision = latestRevision; setRevision(latestRevision); setLeaseAccess("active");
    const identifiedIntake = normalizedIntake(latestIntake, identity);
    if (dirtyRef.current) {
      const decision = decideDraftRecovery({ authenticated: true, activeMembership: true, assignedOwner: true, editableDraft: true, leaseValid: true, hasUnsaved: true, expectedRevision: d.revision as number, latestRevision, localMatchesLatest: sameDraft(intake, commercial, latestIntake, latestCommercial) });
      if (decision === "already-committed" || decision === "clean") {
        setIntake(identifiedIntake); setCommercial(latestCommercial); setReadOnly(false); dirtyRef.current = identifiedIntake.client_name !== latestIntake.client_name || identifiedIntake.salesperson_name !== latestIntake.salesperson_name; setHasUnsaved(dirtyRef.current); setRecoveryText(""); setSaveState(dirtyRef.current ? "dirty" : "clean"); setMessage("The latest committed draft matches these fields. No duplicate write was made."); return true;
      }
      if (decision === "conflict") { setReadOnly(true); setSaveState("conflict"); setMessage("A newer committed revision differs from your unsaved draft. No overwrite was attempted. Copy your changes or load the latest draft to compare."); return false; }
      setReadOnly(false); setSaveState("dirty"); setMessage("Authorization, lease ownership and revision are verified. Retrying the retained draft with revision protection."); return true;
    }
    setIntake(identifiedIntake); setCommercial(latestCommercial); setReadOnly(false);
    const identityChanged = identifiedIntake.client_name !== latestIntake.client_name || identifiedIntake.salesperson_name !== latestIntake.salesperson_name;
    dirtyRef.current = identityChanged; setHasUnsaved(identityChanged); setSaveState(identityChanged ? "dirty" : "clean"); setMessage(identityChanged ? "Client contact and salesperson details were filled from the saved records. Autosave is pending." : "");
    void refreshFiles();
    return true;
  }, [clearConfidential, commercial, endpoint, identity, intake, leaseKey, markActivity, props.currentUserId, props.versionId, rememberSaved, setLeaseAccess, setSaveState]);

  useEffect(() => {
    const markOffline = () => {
      if (leaseRef.current) { setLeaseAccess("uncertain"); if (dirtyRef.current) setSaveState("uncertain"); setMessage("Connection lost. Changes are not confirmed as saved. Reconnect, then verify the lease before retrying."); }
    };
    const markOnline = () => {
      if (leaseRef.current) { setLeaseAccess("uncertain"); if (dirtyRef.current) setSaveState("uncertain"); setMessage("Connection restored. Verify the lease before retrying any unsaved changes."); }
    };
    window.addEventListener("offline", markOffline);
    window.addEventListener("online", markOnline);
    return () => { window.removeEventListener("offline", markOffline); window.removeEventListener("online", markOnline); };
  }, [setLeaseAccess, setSaveState]);

  const releaseHeldLease = useCallback((held: Lease | null) => {
    if (!held) return;
    const body = JSON.stringify({ versionId: props.versionId, instanceId: held.instanceId, token: held.token, fence: held.fence });
    void fetch(`${endpoint}/lease`, { method: "DELETE", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => null);
    forgetDraftLease(leaseKey);
  }, [endpoint, leaseKey, props.versionId]);
  const loseLease = useCallback(async (reason: string, forceClear = false) => {
    const held = leaseRef.current;
    savingRef.current = false; setLease(null); leaseRef.current = null; forgetDraftLease(leaseKey); setLeaseAccess("none"); setReadOnly(true); needsTakeoverRef.current = false; setNeedsTakeover(false);
    releaseHeldLease(held);
    if (forceClear) { clearConfidential(reason); return; }
    const accessCheck = await boundedFetch(endpoint, { cache: "no-store" });
    if (!accessCheck) { setLeaseAccess("uncertain"); if (dirtyRef.current) setSaveState("uncertain"); setMessage(`${reason} Access could not be checked yet. Unsaved text is retained, and protected writes remain paused.`); return; }
    if (accessCheck.status === 401 || accessCheck.status === 403 || accessCheck.status === 404) { clearConfidential(reason); return; }
    const latest = await accessCheck.json().catch(() => null); const proposal = latest?.proposal as Record<string, unknown> | undefined;
    if (!accessCheck.ok || !proposal) { setLeaseAccess("uncertain"); if (dirtyRef.current) setSaveState("uncertain"); setMessage(`${reason} Access could not be verified. Unsaved text is retained and writes remain paused.`); return; }
    if (proposal.owner_id !== props.currentUserId || proposal.status !== "draft") { clearConfidential(reason); return; }
    setLeaseAccess("none"); setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage(`${reason} The lease ended, but your authorized draft access remains. Unsaved text is retained. Continue working in this tab to resume editing.`);
  }, [clearConfidential, endpoint, leaseKey, props.currentUserId, releaseHeldLease, setLeaseAccess, setSaveState]);
  const restoreRetainedLease = useCallback(async () => {
    const retained = retainedDraftLeases.get(leaseKey)?.lease;
    if (!retained) return false;
    const heartbeat = await boundedFetch(`${endpoint}/lease`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: retained.instanceId, token: retained.token, fence: retained.fence, ownerEpoch: retained.ownerEpoch, idleSeconds: 0 }) });
    if (!heartbeat?.ok) { forgetDraftLease(leaseKey); return false; }
    setLease(retained); leaseRef.current = retained; rememberDraftLease(leaseKey, retained); setLeaseAccess("uncertain"); needsTakeoverRef.current = false; setNeedsTakeover(false); markActivity();
    const latestResponse = await boundedFetch(endpoint, { cache: "no-store" });
    const latest = await latestResponse?.json().catch(() => null);
    const proposal = latest?.proposal as Record<string, unknown> | undefined; const version = latest?.version as Record<string, unknown> | undefined;
    if (!latestResponse?.ok || !proposal || !version || proposal.owner_id !== props.currentUserId || proposal.status !== "draft" || version.id !== props.versionId) {
      setLease(null); leaseRef.current = null; forgetDraftLease(leaseKey); setLeaseAccess("none"); setReadOnly(true); return false;
    }
    const latestRevision = Number(version.revision);
    if (!Number.isInteger(latestRevision) || latestRevision < 0) { setLeaseAccess("uncertain"); setMessage("The current draft revision could not be verified. Writes remain paused."); return false; }
    const latestIntake = normalizedIntake((version.intake ?? {}) as Record<string, unknown>);
    const latestCommercial = inputCommercial((version.commercial ?? {}) as Record<string, unknown>);
    const identifiedIntake = normalizedIntake(latestIntake, identity);
    retained.revision = latestRevision; rememberDraftLease(leaseKey, retained); rememberSaved(latestIntake, latestCommercial, latestRevision);
    const identityChanged = identifiedIntake.client_name !== latestIntake.client_name || identifiedIntake.salesperson_name !== latestIntake.salesperson_name;
    setRevision(latestRevision); setIntake(identifiedIntake); setCommercial(latestCommercial); setReadOnly(false); dirtyRef.current = identityChanged; setHasUnsaved(identityChanged); setSaveState(identityChanged ? "dirty" : "clean"); setLeaseAccess("active"); setMessage("");
    return true;
  }, [endpoint, identity, leaseKey, markActivity, props.currentUserId, props.versionId, rememberSaved, setLeaseAccess, setSaveState]);
  const acquireInFlight = useRef<Promise<boolean> | null>(null);
  const acquireExclusive = useCallback(async (takeover: boolean) => {
    if (acquireInFlight.current) await acquireInFlight.current;
    if (!takeover && leaseRef.current && leaseAccessRef.current === "active") return true;
    const pending = acquire(takeover);
    acquireInFlight.current = pending;
    try { return await pending; }
    finally { if (acquireInFlight.current === pending) acquireInFlight.current = null; }
  }, [acquire]);
  const acquireExclusiveRef = useRef(acquireExclusive);
  const restoreRetainedLeaseRef = useRef(restoreRetainedLease);
  acquireExclusiveRef.current = acquireExclusive;
  restoreRetainedLeaseRef.current = restoreRetainedLease;
  useEffect(() => {
    editorAlive.current = true;
    if (props.status !== "draft" || props.ownerId !== props.currentUserId) return;
    const retained = retainedDraftLeases.get(leaseKey);
    if (retained?.timer) { clearTimeout(retained.timer); retained.timer = null; }
    const start = window.setTimeout(() => {
      if (!editorAlive.current || leaseRef.current) return;
      void (async () => {
        if (await restoreRetainedLeaseRef.current()) return;
        if (!editorAlive.current || leaseRef.current) return;
        if (await acquireExclusiveRef.current(false)) return;
        await new Promise((resolve) => window.setTimeout(resolve, 450));
        if (!editorAlive.current || leaseRef.current) return;
        await acquireExclusiveRef.current(false);
      })();
    }, 0);
    const releaseOnHide = () => { releaseHeldLease(leaseRef.current); leaseRef.current = null; };
    window.addEventListener("pagehide", releaseOnHide);
    return () => {
      editorAlive.current = false;
      window.clearTimeout(start);
      window.removeEventListener("pagehide", releaseOnHide);
      const current = leaseRef.current ?? retainedDraftLeases.get(leaseKey)?.lease ?? null;
      if (!current) return;
      rememberDraftLease(leaseKey, current);
      const entry = retainedDraftLeases.get(leaseKey);
      if (!entry) return;
      entry.timer = setTimeout(() => { releaseHeldLease(entry.lease); }, 250);
    };
  }, [leaseKey, props.currentUserId, props.ownerId, props.status, releaseHeldLease]);
  useEffect(() => {
    if (props.status !== "draft" || props.ownerId !== props.currentUserId) return;
    const onActivity = () => {
      if (document.visibilityState !== "visible") return;
      if (leaseRef.current && leaseAccessRef.current === "active") { markActivity(); return; }
      if (needsTakeoverRef.current || leaseRef.current) return;
      void acquireExclusiveRef.current(false);
    };
    window.addEventListener("pointerdown", onActivity);
    window.addEventListener("keydown", onActivity);
    return () => {
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
    };
  }, [markActivity, props.currentUserId, props.ownerId, props.status]);
  useEffect(() => {
    if (!needsTakeover || props.status !== "draft" || props.ownerId !== props.currentUserId) return;
    const timer = window.setInterval(() => {
      if (!editorAlive.current || leaseRef.current) return;
      void acquireExclusiveRef.current(false);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [needsTakeover, props.currentUserId, props.ownerId, props.status]);
  useEffect(() => {
    if (leaseRef.current || dirtyRef.current || !readOnly) return;
    setIntake(normalizedIntake(props.initialIntake)); setCommercial(inputCommercial(props.initialCommercial)); setRevision(props.initialRevision);
    rememberSaved(normalizedIntake(props.initialIntake), inputCommercial(props.initialCommercial), props.initialRevision);
  }, [props.initialCommercial, props.initialIntake, props.initialRevision, readOnly, rememberSaved]);

  useEffect(() => {
    if (!lease) return;
    const timer = setInterval(async () => {
      const current = leaseRef.current; if (!current || document.visibilityState !== "visible" || leaseAccessRef.current !== "active") return;
      if (!navigator.onLine) { setLeaseAccess("uncertain"); if (dirtyRef.current) setSaveState("uncertain"); setMessage("Connection lost. Changes are not confirmed as saved. Reconnect, then verify the lease before retrying."); return; }
      const idleSeconds = Math.floor((Date.now() - lastActivity.current) / 1000); if (idleSeconds >= 300) { loseLease("Editing paused after five minutes without activity."); return; }
      const response = await boundedFetch(`${endpoint}/lease`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: current.instanceId, token: current.token, fence: current.fence, ownerEpoch: current.ownerEpoch, idleSeconds }) });
      if (!response) { setLeaseAccess("uncertain"); if (dirtyRef.current) setSaveState("uncertain"); setMessage("The lease check could not reach the server. No save is claimed; reconnect and verify access before retrying."); return; }
      if (!response.ok) {
        if (response.status !== 401 && response.status !== 404 && response.status !== 409) { setLeaseAccess("uncertain"); if (dirtyRef.current) setSaveState("uncertain"); setMessage("The lease check could not be confirmed. No save is claimed; retry the access check when the server is available."); return; }
        await loseLease("The server confirmed that this editing lease expired or was replaced.");
        if (editorAlive.current) await acquireExclusiveRef.current(false);
        return;
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, [lease, endpoint, props.versionId, loseLease, setLeaseAccess, setSaveState]);

  const refreshCanonicalSections = useCallback(async () => {
    const currentLease = leaseRef.current;
    if (!currentLease) return;
    const refreshed = await boundedFetch(`${endpoint}/canonical-sections`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: currentLease.instanceId, token: currentLease.token, fence: currentLease.fence, ownerEpoch: currentLease.ownerEpoch, expectedRevision: currentLease.revision }) });
    const refreshData = await refreshed?.json().catch(() => ({}));
    if (refreshed?.ok && Number.isInteger(refreshData?.revision)) {
      currentLease.revision = refreshData.revision; setRevision(refreshData.revision);
      const latest = await boundedFetch(endpoint, { cache: "no-store" });
      const latestJson = await latest?.json().catch(() => null);
      if (latestJson?.version?.proposal_document) setLiveDocument(latestJson.version.proposal_document as ProposalDocument);
      if (latestJson?.version?.commercial) {
        const nextCommercial = inputCommercial(latestJson.version.commercial as Record<string, unknown>);
        setCommercial(nextCommercial);
        rememberSaved(normalizedIntake((latestJson.version.intake ?? {}) as Record<string, unknown>, identity), nextCommercial, refreshData.revision);
      }
    }
  }, [endpoint, identity, props.versionId, rememberSaved]);
  const checkedSources = useRef("");
  const applyExtractedCommercial = useCallback(async () => {
    const current = leaseRef.current;
    if (!current || readOnly || leaseAccessRef.current !== "active" || savingRef.current || dirtyRef.current) return;
    const latestResponse = await boundedFetch(endpoint, { cache: "no-store" });
    const latest = await latestResponse?.json().catch(() => null);
    const version = latest?.version as { intake?: Record<string, unknown>; commercial?: Record<string, unknown> } | undefined;
    if (!version) return;
    // Priced drafts are checked once per set of sources, so clearing a term by hand is not undone while typing.
    const sourceKey = JSON.stringify([version.intake?.estimated_pricing, version.intake?.proposed_timeline, files.map((file) => [file.id, file.state, file.include_in_generation])]);
    if (version.commercial?.kind !== "tbd" && checkedSources.current === sourceKey) return;
    const response = await boundedFetch(`${endpoint}/commercial-extraction`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: current.instanceId, token: current.token, fence: current.fence, ownerEpoch: current.ownerEpoch, expectedRevision: current.revision }) });
    const data = await response?.json().catch(() => ({}));
    if (!response?.ok) return;
    checkedSources.current = sourceKey;
    if (!data?.applied && data?.sectionsStale) { await refreshCanonicalSections(); return; }
    if (!data?.applied || !data?.commercial) return;
    current.revision = data.revision; setRevision(data.revision);
    if (dirtyRef.current) { checkedSources.current = ""; return; }
    const nextCommercial = inputCommercial(data.commercial as Record<string, unknown>);
    setCommercial(nextCommercial);
    rememberSaved(normalizedIntake((latest?.version?.intake ?? intake) as Record<string, unknown>, identity), nextCommercial, data.revision);
    await refreshCanonicalSections();
  }, [endpoint, files, identity, intake, props.versionId, readOnly, refreshCanonicalSections, rememberSaved]);
  const save = useCallback(async () => {
    const current = leaseRef.current; if (!current || readOnly || !networkOnline || leaseAccessRef.current !== "active" || savingRef.current) return !dirtyRef.current;
    if (!dirtyRef.current) return true;
    if (saveStateRef.current !== "dirty" && saveStateRef.current !== "invalid") return false;
    savingRef.current = true; setSaveState("saving"); const sequence = editSequence.current; const snapshotIntake = { ...intake }; const snapshotCommercial = { ...commercial };
    const persisted = persistedDraftRef.current;
    if (sameDraft(snapshotIntake, snapshotCommercial, persisted.intake, persisted.commercial)) {
      savingRef.current = false; dirtyRef.current = false; setHasUnsaved(false); setRecoveryText(""); setSaveState("clean"); setMessage("These fields match the last verified saved draft. No duplicate save or revision was created."); return true;
    }
    const response = await boundedFetch(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: current.instanceId, token: current.token, fence: current.fence, ownerEpoch: current.ownerEpoch, expectedRevision: current.revision, intake: snapshotIntake, commercial: snapshotCommercial }) });
    const data = await response?.json().catch(() => ({})); savingRef.current = false;
    if (leaseRef.current !== current) return false;
    if (!response?.ok) {
      if (response?.status === 400) { setSaveState("invalid"); setMessage(data?.error ?? "This field needs attention before it can be saved."); return false; }
      if (response?.status === 401) { loseLease(data?.error ?? "Editing access was denied."); return false; }
      setLeaseAccess("uncertain"); setSaveState("uncertain"); setMessage(data?.error ?? "Could not confirm the save. Your text is still unsaved; verify the lease before retrying."); return false;
    }
    if (!Number.isInteger(data?.revision) || data.revision < current.revision) { setLeaseAccess("uncertain"); setSaveState("uncertain"); setMessage("The server response did not confirm a revision. Verify the lease and compare the latest saved draft."); return false; }
    current.revision = data.revision; setRevision(data.revision);
    const savedCommercial = data?.commercial ? inputCommercial(data.commercial as Record<string, unknown>) : inputCommercial(snapshotCommercial);
    if (data?.commercial) setCommercial(savedCommercial);
    rememberSaved(snapshotIntake, savedCommercial, data.revision); dirtyRef.current = editSequence.current !== sequence; setHasUnsaved(dirtyRef.current); if (!dirtyRef.current) setRecoveryText(""); setSavedAt(data.savedAt); setSaveState(dirtyRef.current ? "dirty" : "clean"); setMessage(dirtyRef.current ? "A previous revision saved; newer changes remain unsaved." : "All changes saved.");
    if (!dirtyRef.current && (savedCommercial.kind === "fixed" || savedCommercial.kind === "range" || props.versionNo > 1) && leaseRef.current) {
      await refreshCanonicalSections();
    }
    return !dirtyRef.current;
  }, [commercial, endpoint, intake, loseLease, networkOnline, props.versionId, props.versionNo, readOnly, refreshCanonicalSections, rememberSaved, setLeaseAccess, setSaveState]);
  // Autosave waits while a question is open, so changes being discarded are not saved first.
  useEffect(() => { if (confirming || !lease || readOnly || !networkOnline || leaseAccess !== "active" || saveState !== "dirty") return; if (saveTimer.current) clearTimeout(saveTimer.current); saveTimer.current = setTimeout(() => void save(), 1100); return () => { if (saveTimer.current) clearTimeout(saveTimer.current); }; }, [confirming, lease, leaseAccess, networkOnline, readOnly, intake, commercial, save, saveState]);
  useEffect(() => {
    if (!lease || readOnly || !networkOnline || leaseAccess !== "active" || dirtyRef.current) return;
    void applyExtractedCommercial();
  }, [applyExtractedCommercial, files, lease, leaseAccess, networkOnline, readOnly, savedCommercial]);
  const retrySave = useCallback(async () => {
    const current = leaseRef.current;
    if (!current || !networkOnline || !navigator.onLine || revalidating) return;
    if (savingRef.current) { setMessage("The previous save request is still settling. Wait for its status before retrying."); return; }
    setRevalidating(true); setLeaseAccess("uncertain"); setMessage("Checking the current lease and latest saved revision before retrying.");
    try {
      const idleSeconds = Math.floor((Date.now() - lastActivity.current) / 1000);
      const heartbeat = await boundedFetch(`${endpoint}/lease`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: current.instanceId, token: current.token, fence: current.fence, ownerEpoch: current.ownerEpoch, idleSeconds }) });
      if (!heartbeat) { setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("The lease check did not reach the server. Your draft was not saved; try again when connected."); return; }
      if (!heartbeat.ok) {
        if (heartbeat.status !== 401 && heartbeat.status !== 404 && heartbeat.status !== 409) { setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("The server could not confirm the lease. Your draft was not saved; try the access check again."); return; }
        await loseLease("The server confirmed that this editing lease expired or was replaced.");
        if (editorAlive.current) await acquireExclusiveRef.current(false);
        return;
      }
      const latestResponse = await boundedFetch(endpoint, { cache: "no-store" });
      if (!latestResponse) { setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("Lease verified, but the latest saved revision could not be loaded. Retry the check before saving."); return; }
      if (!latestResponse.ok) {
        if (latestResponse.status !== 401 && latestResponse.status !== 404) { setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("Lease verified, but the latest revision is temporarily unavailable. No save was attempted."); return; }
        loseLease("Workspace access or the draft version is no longer available."); return;
      }
      const latest = await latestResponse.json().catch(() => null);
      const latestVersion = latest?.version as Record<string, unknown> | undefined;
      const latestRevision = Number(latestVersion?.revision);
      if (!latestVersion || !Number.isInteger(latestRevision)) { setLeaseAccess("uncertain"); setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("The latest revision response was incomplete. No save was attempted; verify access again."); return; }
      if (latestVersion.id !== props.versionId) { loseLease("The current draft version changed."); return; }
      setLeaseAccess("active");
      if (latestRevision > current.revision) {
        if (!dirtyRef.current || sameDraft(intake, commercial, (latestVersion.intake ?? {}) as Record<string, unknown>, (latestVersion.commercial ?? {}) as Record<string, unknown>)) {
          const nextSavedIntake = normalizedIntake((latestVersion.intake ?? {}) as Record<string, unknown>); const nextSavedCommercial = inputCommercial((latestVersion.commercial ?? {}) as Record<string, unknown>); current.revision = latestRevision; setRevision(latestRevision); setIntake(nextSavedIntake); setCommercial(nextSavedCommercial); rememberSaved(nextSavedIntake, nextSavedCommercial, latestRevision); dirtyRef.current = false; setHasUnsaved(false); setRecoveryText(""); setReadOnly(false); setSaveState("clean"); setSavedAt(String(latestVersion.updated_at ?? "")); setMessage("The earlier save is confirmed in the latest committed revision. No duplicate write was made."); return;
        }
        setSaveState("conflict"); setMessage("A newer committed revision differs from your unsaved text. No overwrite was attempted. Copy your changes or load the latest draft to compare."); return;
      }
      if (latestRevision < current.revision) { setReadOnly(true); setSaveState(dirtyRef.current ? "conflict" : "clean"); setMessage("The server revision is older than this lease checkpoint. No save was attempted; reload the latest committed draft."); return; }
      if (!dirtyRef.current || sameDraft(intake, commercial, (latestVersion.intake ?? {}) as Record<string, unknown>, (latestVersion.commercial ?? {}) as Record<string, unknown>)) {
        const nextSavedIntake = normalizedIntake((latestVersion.intake ?? {}) as Record<string, unknown>); const nextSavedCommercial = inputCommercial((latestVersion.commercial ?? {}) as Record<string, unknown>); rememberSaved(nextSavedIntake, nextSavedCommercial, latestRevision); setIntake(nextSavedIntake); setCommercial(nextSavedCommercial); current.revision = latestRevision; setRevision(latestRevision); dirtyRef.current = false; setHasUnsaved(false); setRecoveryText(""); setReadOnly(false); setSaveState("clean"); setSavedAt(String(latestVersion.updated_at ?? "")); setMessage("The current fields already match the committed draft."); return;
      }
      setReadOnly(false); setSaveState("dirty"); setMessage("Lease and revision verified. Retrying this draft with the current revision check."); await save();
    } finally { setRevalidating(false); }
  }, [commercial, endpoint, intake, loseLease, networkOnline, props.versionId, rememberSaved, revalidating, save, setLeaseAccess, setSaveState]);

  const loadLatest = useCallback(async () => {
    if (!networkOnline || !navigator.onLine) { setMessage("Reconnect before loading the latest committed draft."); return; }
    if (savingRef.current) { setMessage("Wait for the current save request to settle before loading another revision."); return; }
    if (dirtyRef.current) {
      if (!await confirm({ title: "Discard your unsaved changes?", description: "Your unsaved changes will be lost and replaced with the latest saved draft. Copy anything you want to keep first.", confirmLabel: "Discard changes", cancelLabel: "Keep editing", danger: true })) return;
      if (savingRef.current) { setMessage("Wait for the current save to finish, then try again."); return; }
    }
    const response = await boundedFetch(endpoint, { cache: "no-store" });
    if (!response?.ok) { setMessage("The latest committed draft could not be loaded. Your current text remains unsaved in this tab."); return; }
    const latest = await response.json().catch(() => null); const proposal = latest?.proposal as Record<string, unknown> | undefined; const version = latest?.version as Record<string, unknown> | undefined;
    if (!proposal || proposal.owner_id !== props.currentUserId || proposal.status !== "draft") { await loseLease("Your assigned edit access ended.", true); return; }
    if (!version || version.id !== props.versionId || !Number.isInteger(Number(version.revision))) { setMessage("The current version changed. Refresh the page to open the latest version."); return; }
    const latestIntake = normalizedIntake((version.intake ?? {}) as Record<string, unknown>); const latestCommercial = inputCommercial((version.commercial ?? {}) as Record<string, unknown>); const latestRevision = Number(version.revision);
    setIntake(latestIntake); setCommercial(latestCommercial); setRevision(latestRevision); rememberSaved(latestIntake, latestCommercial, latestRevision);
    if (leaseRef.current && leaseAccessRef.current === "active") leaseRef.current.revision = Number(version.revision);
    dirtyRef.current = false; setHasUnsaved(false); editSequence.current += 1; setSaveState("clean"); setSavedAt(String(version.updated_at ?? "")); setRecoveryText(""); setMessage("Loaded the latest committed draft. No save was made.");
  }, [confirm, endpoint, loseLease, networkOnline, props.currentUserId, props.versionId, rememberSaved, setSaveState]);

  function updateIntake(key: string, value: string) { markEdited(); setIntake((previous) => ({ ...previous, [key]: value })); if (attemptedStep === intakeStep) setStepIssues(validateIntakeStep(intakeStep, { ...intake, [key]: value }, commercial)); }
  async function reassign(event: React.FormEvent<HTMLFormElement>) { event.preventDefault(); if ((dirtyRef.current || sectionUnsavedRef.current || lease) && !await confirm({ title: "Reassign this proposal?", description: "Editing will stop for the current owner straight away, and any unsaved changes will be lost. Copy anything you want to keep first.", confirmLabel: "Reassign proposal", danger: true })) return; const response = await fetch(endpoint, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ownerId, reason: reassignReason }) }); const data = await response.json(); if (!response.ok) setMessage(data.error ?? "Ownership change failed."); else loseLease("The proposal has a new owner. Editing here has stopped."); }
  async function archive() { setArchiving(true); try { const r = await fetch(endpoint, { method: "DELETE" }); const d = await r.json().catch(() => ({})); if (!r.ok) setMessage(d.error ?? "Archive failed."); else { setArchiveOpen(false); loseLease("Draft archived and editing stopped."); } } catch { setMessage("Connection lost. Archive status could not be confirmed."); } finally { setArchiving(false); } }
  async function refreshFiles() { const r = await fetch(`${endpoint}/files`, { cache: "no-store" }); const d = await r.json().catch(() => ({})); if (r.ok) setFiles(d.files); }
  function leasePayload() { const current = leaseRef.current; if (!current) return null; return { versionId: props.versionId, instanceId: current.instanceId, token: current.token, fence: current.fence, ownerEpoch: current.ownerEpoch }; }
  async function uploadFiles(selected: File[]) {
    if (!selected.length) return;
    if (!leaseRef.current) { setFileMessage("Editing access is required to upload supporting files."); return; }
    const rejections: UploadRejection[] = [];
    const knownHashes = new Set(files.map((file) => file.sha256).filter((value): value is string => Boolean(value)));
    let slotCount = occupyingAttachmentCount(files);
    for (const file of selected) {
      const contentIssue = fileContentIssue(file);
      if (contentIssue) { rejections.push({ fileName: file.name, ...contentIssue }); continue; }
      const digest = await hashFileSha256(file).catch(() => null);
      const issue = classifyUploadIssue(file, { duplicate: Boolean(digest && knownHashes.has(digest)), currentCount: slotCount });
      if (issue) { rejections.push({ fileName: file.name, ...issue }); continue; }
      setFileMessage(`Uploading ${file.name}…`);
      const body = new FormData(); const lease = leasePayload(); if (!lease) { setFileMessage("Editing access is required to upload supporting files."); break; }
      body.set("file", file); body.set("versionId", lease.versionId); body.set("instanceId", lease.instanceId); body.set("token", lease.token); body.set("fence", String(lease.fence)); body.set("ownerEpoch", String(lease.ownerEpoch));
      const r = await fetch(`${endpoint}/files`, { method: "POST", body }).catch(() => null); const d = await r?.json().catch(() => ({}));
      if (!r?.ok) {
        const serverIssue = issueFromServerError(d?.error, r?.status ?? 0);
        if (r?.status === 422) { await refreshFiles(); continue; }
        if (serverIssue) rejections.push({ fileName: file.name, ...serverIssue });
        else if (r?.status === 502) rejections.push({ fileName: file.name, kind: "format", title: "Upload failed", message: d?.error ?? "The file could not be stored.", recovery: "Remove the failed record if it appears, then try again." });
        else rejections.push({ fileName: file.name, kind: "format", title: "Upload failed", message: d?.error ?? "This file could not be uploaded. Other files were left unchanged.", recovery: "Check the file and try again." });
      } else {
        slotCount += 1;
        if (digest) knownHashes.add(digest);
      }
      await refreshFiles();
    }
    setFileMessage("");
    if (rejections.length) setUploadRejections(rejections);
  }
  async function removeFile(fileId: string) { const noAccess = "Editing access is required to remove a supporting file."; if (!leasePayload()) { setFileMessage(noAccess); return; } const name = files.find((file) => file.id === fileId)?.original_name; if (!await confirm({ title: "Remove this document?", description: `${name ? `“${name}”` : "This document"} will be removed from the draft and will no longer be used to write the proposal.`, confirmLabel: "Remove document", danger: true })) return; const lease = leasePayload(); if (!lease) { setFileMessage(noAccess); return; } const r = await fetch(`${endpoint}/files/${fileId}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify(lease) }); const d = await r.json().catch(() => ({})); if (!r.ok) setFileMessage(d.error ?? "File removal failed; its record was retained."); else { setFiles((current) => current.filter((file) => file.id !== fileId)); setFileMessage("File removed."); await refreshFiles(); } }
  async function toggleInclude(fileId: string, include: boolean) { const lease = leasePayload(); if (!lease) { setFileMessage("Editing access is required to change document inclusion."); return; } const r = await fetch(`${endpoint}/files/${fileId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...lease, include }) }); const d = await r.json().catch(() => ({})); if (!r.ok) setFileMessage(d.error ?? "Inclusion could not be saved."); else { setFiles((current) => current.map((file) => file.id === fileId ? { ...file, include_in_generation: include } : file)); setFileMessage(include ? "Document included for proposal generation." : "Document excluded from proposal generation."); } }
  async function retryFile(fileId: string) { const lease = leasePayload(); if (!lease) { setFileMessage("Editing access is required to retry extraction."); return; } setFileMessage("Retrying text extraction…"); const r = await fetch(`${endpoint}/files/${fileId}/retry`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(lease) }); const d = await r.json().catch(() => ({})); await refreshFiles(); setFileMessage(r.ok ? "Text extraction completed." : d.error ?? "Extraction retry failed."); }
  function updateCommercial(next: Commercial) { markEdited(); setCommercial(next); if (attemptedStep === intakeStep) setStepIssues(validateIntakeStep(intakeStep, intake, next)); }
  function applyImportedIntake(nextIntake: Record<string, string>, nextCommercial: Record<string, unknown> | null) {
    markEdited();
    setIntake((current) => ({ ...normalizedIntake(nextIntake), salesperson_name: current.salesperson_name }));
    if (nextCommercial) setCommercial(inputCommercial(nextCommercial));
    setMessage("Imported values are in this draft. Save to keep them. Nothing was generated or submitted.");
  }
  async function copyRecovery() {
    if (!dirtyRef.current) { setMessage("There are no unsaved changes to copy."); return; }
    const payload = JSON.stringify({ intake, commercial: inputCommercial(commercial) }, null, 2); setRecoveryText(payload);
    try { await navigator.clipboard.writeText(payload); setMessage("Unsaved draft copied. It remains unsaved; compare before reapplying after loading another revision."); }
    catch { setMessage("Clipboard access was blocked. Select and copy the recovery text shown below; it remains unsaved."); }
  }
  const saveLabel = sectionUnsaved ? "Proposal section edits are unsaved" : !networkOnline ? (hasUnsaved ? "Offline · unsaved changes" : "Offline") : leaseAccess === "uncertain" ? (hasUnsaved ? "Save status uncertain" : "Editing access needs verification") : saveState === "saving" ? "Saving changes…" : saveState === "dirty" ? "Unsaved changes" : saveState === "conflict" ? "Newer revision · manual recovery needed" : saveState === "invalid" ? "Unsaved changes need correction" : savedAt ? `Saved at ${new Date(savedAt).toLocaleTimeString()}` : lease ? "Saved" : readOnly ? "Read-only" : "Preparing editing…";
  const fieldsDisabled = readOnly || !networkOnline || leaseAccess !== "active" || saveState === "uncertain" || saveState === "conflict";
  const canSubmit = props.status === "draft" && props.ownerId === props.currentUserId && !readOnly && Boolean(lease) && leaseAccess === "active" && networkOnline && !hasUnsaved && !sectionUnsaved && saveState === "clean";
  const history = Array.isArray(props.history) ? props.history as Record<string, unknown>[] : [];
  const hasPendingChanges = hasUnsaved || sectionUnsaved;
  async function persistThen(next: () => void, allowInvalid = false) {
    if (fieldsDisabled) { next(); return true; }
    if (savingRef.current) { setMessage("Wait for the current save to finish before continuing."); return false; }
    if (dirtyRef.current) {
      const saved = await save();
      if (!saved) return allowInvalid;
    }
    next();
    return true;
  }
  function showStepIssues(step: number) {
    const issues = validateIntakeStep(step, intake, commercial);
    setAttemptedStep(step);
    setStepIssues(issues);
    return issues;
  }
  async function continueFromStep(acknowledgeDocuments = false) {
    if (intakeStep >= 5) return;
    if (!fieldsDisabled) {
      const issues = showStepIssues(intakeStep);
      if (issues.length) { setMessage(issues[0]?.message ?? "Complete the required fields in this step before continuing."); return; }
    } else if (!intakeStepIsValid(intakeStep, savedIntake, savedCommercial) && intakeStep < 4) {
      setMessage("This saved step is incomplete.");
      return;
    }
    const moved = await persistThen(() => {
      if (intakeStep === 4 || acknowledgeDocuments) setSupportingStepAcknowledged(true);
      setStepIssues([]);
      setAttemptedStep(0);
      setIntakeStep((step) => Math.min(5, step + 1));
    });
    if (!moved) setMessage("Save this step before continuing.");
  }
  async function confirmLeaveUnsaved() {
    if (!hasPendingChanges) return true;
    return confirm({ title: "Leave without saving?", description: "You have unsaved changes on this page. If you leave now, they may be lost.", confirmLabel: "Leave without saving", cancelLabel: "Keep editing", danger: true });
  }
  async function changeTab(next: WorkspaceTab) {
    if (next === tab) return true;
    if (!await confirmLeaveUnsaved()) return false;
    setTab(next);
    return true;
  }
  async function changeStep(next: number) {
    if (next === intakeStep) return;
    if (next < intakeStep) {
      if (!fieldsDisabled && dirtyRef.current) {
        void persistThen(() => { setStepIssues([]); setIntakeStep(next); }, true);
        return;
      }
      if (!await confirmLeaveUnsaved()) return;
      setStepIssues([]);
      setIntakeStep(next);
      return;
    }
    if (!fieldsDisabled) {
      const issues = showStepIssues(intakeStep);
      if (issues.length) { setMessage(issues[0]?.message ?? "Complete the required fields in this step before continuing."); return; }
    }
    void persistThen(() => {
      const acknowledged = supportingStepAcknowledged || intakeStep === 4;
      if (intakeStep === 4) setSupportingStepAcknowledged(true);
      const completed = completedIntakeSteps({
        intake,
        commercial,
        savedIntake: intake,
        savedCommercial: commercial,
        supportingStepAcknowledged: acknowledged,
      });
      if (!canOpenIntakeStep(next, intakeStep, completed)) {
        setMessage("Complete and save the earlier steps before opening this step.");
        return;
      }
      setStepIssues([]);
      setAttemptedStep(0);
      setIntakeStep(next);
    });
  }
  const loadGeneration = useCallback(async () => {
    const response = await boundedFetch(`${endpoint}/generate`, { cache: "no-store" });
    if (!response?.ok) return null;
    const data = await response.json().catch(() => null);
    if (!data || !Array.isArray(data.operations) || !Array.isArray(data.candidates)) return null;
    generationOperationsRef.current = data.operations;
    setGenerationOperations(data.operations);
    setGenerationCandidates(data.candidates);
    if (!recoveredGeneration.current && shouldRecoverIntakeGeneration(data.operations, data.candidates)) {
      recoveredGeneration.current = true;
      setTab("intake");
      setIntakeStep(5);
      setSupportingStepAcknowledged(true);
      setGenerationModalDismissed(false);
    }
    return data as { operations: GenerationOperationView[]; candidates: GenerationCandidateView[] };
  }, [endpoint]);
  useEffect(() => {
    const initial = window.setTimeout(() => { void loadGeneration(); }, 0);
    const timer = window.setInterval(() => {
      if (generationLock.current || generationOperationsRef.current.some((operation) => isGenerationBusy(operation.status))) void loadGeneration();
    }, 1500);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, [loadGeneration]);
  const recoveredGenerationPhase = intakeGenerationPhase(generationOperations, generationCandidates);
  const generationPhase = generationStarting || recoveredGenerationPhase === "loading" ? "loading" : generationRequestError ? "failure" : recoveredGenerationPhase;
  const latestGeneration = latestFullGeneration(generationOperations);
  const busyGenerationStatus = latestGeneration?.status ?? generationOperations.find((operation) => isGenerationBusy(operation.status))?.status;
  const generationMessage = generationPhase === "failure"
    ? (generationRequestError || generationFailureMessage(latestGeneration))
    : generationRequestError;
  const currentGenerationStage = generationStageIndex({
    starting: generationStarting,
    status: busyGenerationStatus,
    providerStartedAt: latestGeneration?.provider_started_at,
    candidateId: latestGeneration?.candidate_id,
    hasPendingCandidate: generationPhase === "success",
  });
  const generationModalOpen = !generationModalDismissed && (generationStarting || generationPhase === "loading" || generationPhase === "success" || generationPhase === "failure");
  async function generateProposal() {
    if (generationLock.current || generationStarting || generationOperations.some((operation) => isGenerationBusy(operation.status))) {
      setIntakeStep(5);
      setGenerationModalDismissed(false);
      return;
    }
    const invalid = firstInvalidIntakeStep(intake, commercial);
    if (invalid || !supportingStepAcknowledged) {
      const target = invalid ?? 4;
      setIntakeStep(target);
      setAttemptedStep(target);
      setStepIssues(validateIntakeStep(target, intake, commercial));
      setMessage(invalid ? "Complete and save the required intake steps before generating." : "Continue from supporting material before generating. Documents remain optional.");
      return;
    }
    generationLock.current = true;
    setGenerationStarting(true);
    setGenerationRequestError("");
    setGenerationModalDismissed(false);
    setIntakeStep(5);
    try {
      if (!leaseRef.current || leaseAccessRef.current !== "active") {
        const acquired = await acquireExclusive(false);
        if (!acquired || !leaseRef.current || leaseAccessRef.current !== "active") {
          setGenerationRequestError(needsTakeover ? "This draft is open for editing in another tab. Close that tab to continue here. The saved draft was not changed." : "Editing access is required before generation. The saved draft was not changed.");
          return;
        }
      }
      if (sectionUnsavedRef.current) { setGenerationRequestError("Save proposal section edits before generating."); return; }
      const saved = dirtyRef.current ? await save() : true;
      if (!saved || !leaseRef.current) { setGenerationRequestError("Save this draft before generating."); return; }
      const current = leaseRef.current;
      if (!generationRequestKey.current) generationRequestKey.current = crypto.randomUUID();
      const response = await boundedFetch(`${endpoint}/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: current.instanceId, token: current.token, fence: current.fence, ownerEpoch: current.ownerEpoch, expectedRevision: current.revision, requestKey: generationRequestKey.current, kind: "generate_full", editorialInstruction: "" }) });
      const data = await response?.json().catch(() => ({}));
      if (!response) {
        setGenerationRequestError("The generation request could not be confirmed. Check the status before trying again.");
        await loadGeneration();
        return;
      }
      if (!response.ok) {
        generationRequestKey.current = null;
        const error = data?.error ?? "Generation could not be queued. No proposal content was changed.";
        setGenerationRequestError(error);
        return;
      }
      generationRequestKey.current = null;
      await loadGeneration();
    } finally { generationLock.current = false; setGenerationStarting(false); }
  }
  useEffect(() => { void refreshFiles(); }, [endpoint]);
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current && !sectionUnsavedRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);
  return <div className="proposal-workspace">
    <header className="proposalhead">
      <div>
        <div className="demo-flex"><span className="tiny muted">{proposalReference(props.proposalId)}</span><span className="tiny">Version {props.versionNo}</span><span className={statusBadgeClass(props.status)}>{statusLabel(props.status)}</span></div>
        <h1>{props.title}</h1>
        <div className="propmeta">{props.clientName} · Owner: {props.ownerName || "Assigned owner"} · Reviewer: {props.reviewerName || "Not assigned"}</div>
      </div>
      <div className="demo-flex">
        {readOnly && !lease ? <span className="isreadonly"><DemoIcon name="lock" /> Read-only</span> : <span className={`saveflag${saveState === "dirty" || hasPendingChanges ? " is-unsaved" : ""}`}>{saveState === "clean" && !hasPendingChanges ? "✓ All changes saved" : saveLabel}</span>}
        {lease && leaseAccess !== "active" && <button type="button" className="primary-button" disabled={!networkOnline || revalidating} onClick={() => void retrySave()}>{revalidating ? "Checking access…" : "Verify editing access"}</button>}
        {props.canDuplicate && <DuplicateProposalButton orgId={props.orgId} workspace={props.workspace} proposalId={props.proposalId} title={props.title} />}
        {props.status === "draft" && props.ownerId === props.currentUserId && tab !== "review" && <button type="button" className="primary-button" onClick={() => void changeTab("review")}>Review & submit</button>}
        {props.canReassign && <button type="button" className="quiet-button" onClick={() => setReassignOpen(true)}>Reassign owner</button>}
        {props.status === "draft" && <button type="button" className="icon-action is-danger" aria-label="Archive proposal" title="Archive proposal" onClick={() => setArchiveOpen(true)}><BasketIcon /></button>}
      </div>
    </header>
    {needsTakeover ? <div className="demo-alert" role="status">This draft is open for editing in another tab. Close that tab to continue here. Unsaved work in the other tab is kept.</div> : null}
    {readOnly && !needsTakeover && props.ownerId !== props.currentUserId ? <div className="demo-alert info" role="status">This proposal is assigned to {props.ownerName || "the assigned owner"}. Only the assigned owner can edit it.</div> : null}
    {message ? <p className="editor-message" role="status">{message}</p> : null}
    {hasUnsaved && saveState !== "clean" && <div className="recovery-callout"><strong>{saveState === "conflict" ? "A newer revision needs your review." : saveState === "uncertain" ? "Unsaved changes are held in this tab." : saveState === "invalid" ? "These changes are not saved yet." : "Unsaved changes."}</strong><p>{leaseAccess === "active" ? "Copy your draft or load the latest saved version." : "Writes are paused until editing access is verified."}</p><button type="button" className="quiet-button" onClick={() => void copyRecovery()}>Copy unsaved draft data</button>{networkOnline && <button type="button" className="quiet-button" onClick={() => void loadLatest()}>Compare / load latest saved draft</button>}{recoveryText && <label>Recovery copy<textarea readOnly rows={8} value={recoveryText} onFocus={(event) => event.currentTarget.select()} /></label>}</div>}
    <div className="tabs" role="tablist" aria-label="Proposal workspace">
      {([["intake", "Intake"], ["editor", "Editor"], ["review", "Review"], ["delivery", "Delivery"], ["history", "History"]] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "active" : ""} onClick={() => void changeTab(id)}>{label}</button>)}
    </div>
    {tab === "intake" && <IntakeWizard orgId={props.orgId} proposalId={props.proposalId} step={intakeStep} onStep={(next) => void changeStep(next)} intake={intake} commercial={commercial} savedIntake={savedIntake} savedCommercial={savedCommercial} supportingStepAcknowledged={supportingStepAcknowledged} disabled={fieldsDisabled} canSave={!fieldsDisabled} files={files} fileMessage={fileMessage} issues={stepIssues} generationPhase={generationPhase} generationMessage={generationMessage} generationBusy={generationStarting || generationOperations.some((operation) => isGenerationBusy(operation.status) || operation.status === "unknown")} generationStageIndex={currentGenerationStage} generationUnknown={latestGeneration?.status === "unknown" || generationRequestError.includes("could not be confirmed")} canRetryGeneration={latestGeneration?.status !== "unknown" && !generationRequestError.includes("could not be confirmed") && canRetryGeneration(latestGeneration, generationRequestError)} canGenerate={supportingStepAcknowledged && firstInvalidIntakeStep(intake, commercial) === null} generationModalOpen={generationModalOpen} uploadRejections={uploadRejections} onCloseUploadErrors={() => setUploadRejections([])} onIntake={updateIntake} onCommercial={updateCommercial} onSaveContinue={() => void continueFromStep()} onContinueWithoutDocuments={() => void continueFromStep(true)} onUpload={(selected) => void uploadFiles(selected)} onRemoveFile={(fileId) => void removeFile(fileId)} onToggleInclude={(fileId, include) => void toggleInclude(fileId, include)} onRetryFile={(fileId) => void retryFile(fileId)} onGenerate={() => void generateProposal()} onOpenEditor={() => { setGenerationModalDismissed(true); changeTab("editor"); }} onCheckGeneration={() => { setGenerationRequestError(""); void loadGeneration(); }} onCloseGeneration={() => { setGenerationModalDismissed(true); setGenerationRequestError(""); }} onImport={applyImportedIntake} />}
    {tab === "editor" && <GenerationPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} initialDocument={liveDocument} revision={revision} lease={lease} leaseActive={leaseAccess === "active" && networkOnline} disabled={fieldsDisabled || hasUnsaved} files={files} gaps={props.gaps ?? []} intake={intake} commercial={commercial} onRevision={(next) => { setRevision(next); persistedDraftRef.current = { ...persistedDraftRef.current, revision: next }; if (leaseRef.current) leaseRef.current.revision = next; }} onUnsavedChange={markSectionUnsaved} onDocumentChange={setLiveDocument} acknowledged={acknowledged} onAcknowledged={setAcknowledged} onOpenIntake={async (step, field) => { if (!await changeTab("intake")) return; setStepIssues([]); setIntakeStep(step ?? 3); if (field) revealElement(`[data-field="${field}"]`, '[data-field="investment"]'); }} />}
    {tab === "review" && <div className="demo-split"><section className="demo-panel"><div className="demo-between"><h2>Draft preview</h2><span className={statusBadgeClass(props.status)}>{statusLabel(props.status)}</span></div><ProposalDocumentPreview title={props.title} company={props.clientName} contact={resolvedClientContactName({ intakeContact: String(intake.client_name ?? ""), clientContact: props.clientContactName, companyName: props.clientName })} email={props.contactEmail || String(intake.client_email ?? "")} salesperson={resolvedSalespersonName({ intakeName: String(intake.salesperson_name ?? ""), profileName: props.ownerName })} versionNo={props.versionNo} sections={liveDocument.sections ?? []} commercial={commercial} /></section><aside>{props.status === "draft" && props.ownerId === props.currentUserId ? <SubmissionPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} revision={revision} ownerEpoch={props.ownerEpoch} lease={lease} canSubmit={canSubmit} pendingChanges={hasUnsaved || sectionUnsaved} reviewerId={reviewerId} onReviewerChange={setReviewerId} /> : <section className="demo-panel"><h2>Review</h2><p className="smalltext muted">Only the assigned owner can submit this draft.</p></section>}</aside></div>}
    {tab === "delivery" && <div className="demo-split"><section className="demo-panel"><h2>Client-ready proposal</h2><div className="demo-empty"><DemoIcon name="lock" /><p style={{ marginTop: 10 }}>Client delivery is available only after independent approval.</p><span className="demo-badge gray">Approval required</span></div></section><aside className="demo-panel"><h2>Delivery options</h2><div className="demo-alert"><DemoIcon name="lock" /><div>The current version has not been approved. Export and sending are locked.</div></div><div className="demo-actions stack"><button type="button" className="primary-button" disabled>Download PDF</button><button type="button" className="quiet-button" disabled>Send proposal by email</button></div>{props.status === "draft" && props.ownerId === props.currentUserId && <DeliveryPreferencesPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} contactEmail={props.contactEmail} lease={lease} leaseActive={leaseAccess === "active" && networkOnline} canSave={!hasUnsaved && !sectionUnsaved && saveState === "clean"} revision={revision} onRevision={(next) => { setRevision(next); persistedDraftRef.current = { ...persistedDraftRef.current, revision: next }; if (leaseRef.current) leaseRef.current.revision = next; setLease((current) => current ? { ...current, revision: next } : current); }} />}</aside></div>}
    {tab === "history" && <ProposalHistoryView history={history} status={props.status} versionNo={props.versionNo} workspace={props.workspace} proposalId={props.proposalId} />}
    <AppDialog title={`Archive “${props.title}”?`} open={archiveOpen} onClose={() => { if (!archiving) setArchiveOpen(false); }} danger>
      <p>{hasUnsaved || sectionUnsaved ? "Your unsaved changes will be lost. The saved draft and history will be retained. Editing on this draft will stop." : "The saved draft and history will be retained. Editing on this draft will stop."}</p>
      <div className="dialog-actions">
        <button type="button" className="quiet-button" disabled={archiving} onClick={() => setArchiveOpen(false)}>Cancel</button>
        <button type="button" className="danger-button" disabled={archiving} onClick={() => void archive()}>{archiving ? "Archiving…" : "Archive proposal"}</button>
      </div>
    </AppDialog>
    <AppDialog title="Reassign owner" open={reassignOpen} onClose={() => setReassignOpen(false)}>
      <form className="dialog-form" onSubmit={(event) => { void reassign(event); setReassignOpen(false); }}>
        <label>Active teammate<select value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>{props.members.map((member) => <option value={member.user_id} key={member.user_id}>{member.full_name || member.email} · {member.role}</option>)}</select></label>
        <label><span>Reason <span className="required-mark">*</span></span><textarea required minLength={8} maxLength={500} value={reassignReason} onChange={(event) => setReassignReason(event.target.value)} /></label>
        <div className="dialog-actions"><button type="button" className="quiet-button" onClick={() => setReassignOpen(false)}>Cancel</button><button className="primary-button">Confirm reassignment</button></div>
      </form>
    </AppDialog>
    {confirmDialog}
  </div>;
}
