"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { decideDraftRecovery } from "@/lib/proposals/recovery";
import { sameDraftSnapshot } from "@/lib/proposals/editor-state";
import { GenerationPanel } from "./generation-panel";
import { SubmissionPanel } from "./submission-panel";
import { DeliveryPreferencesPanel } from "./delivery-preferences-panel";
import { IntakeWizard } from "./intake-wizard";
import { AppDialog } from "@/components/app-dialog";
import { proposalReference, statusLabel, normalizeIntake, type IntakeRecord } from "@/lib/intake/fields";
import { canOpenIntakeStep, completedIntakeSteps, firstInvalidIntakeStep, intakeStepIsValid, validateIntakeStep, type IntakeStepIssue } from "@/lib/intake/steps";
import { generationFailureMessage, generationProgressMessage, intakeGenerationPhase, isGenerationBusy, latestFullGeneration, shouldRecoverIntakeGeneration, type GenerationCandidateView, type GenerationOperationView } from "@/lib/proposals/generation-progress";
import type { ProposalDocument } from "@/lib/db/database.types";
type Intake = IntakeRecord;
type WorkspaceTab = "intake" | "editor" | "review" | "delivery" | "history";
type Commercial = Record<string, unknown>;
type Lease = { token: string; instanceId: string; fence: number; ownerEpoch: number; revision: number };
type SaveState = "clean" | "dirty" | "saving" | "uncertain" | "conflict" | "invalid";
type LeaseAccess = "none" | "active" | "uncertain";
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
  return editable;
}
function normalizedIntake(value: Record<string, unknown>): Intake { return normalizeIntake(value); }
function sameDraft(leftIntake: Intake, leftCommercial: Commercial, rightIntake: Record<string, unknown>, rightCommercial: Record<string, unknown>) {
  return sameDraftSnapshot({ intake: normalizedIntake(leftIntake), commercial: inputCommercial(leftCommercial) }, { intake: normalizedIntake(rightIntake), commercial: inputCommercial(rightCommercial) });
}
export function DraftEditor(props: { orgId: string; proposalId: string; workspace: string; currentUserId: string; ownerId: string; ownerEpoch: number; status: string; versionId: string; versionNo: number; title: string; clientName: string; ownerName: string; reviewerName: string; initialTab?: string; initialRevision: number; initialIntake: Record<string, unknown>; initialCommercial: Record<string, unknown>; initialDocument: ProposalDocument; members: { user_id: string; email: string; full_name: string; role: string; status: string }[]; canReassign: boolean; contactEmail: string; files: { id: string; original_name: string; state: string; extraction_error: string | null; byte_size: number }[]; history: unknown; gaps?: { message: string }[] }) {
  const [intake, setIntake] = useState<Intake>(() => normalizedIntake(props.initialIntake));
  const [commercial, setCommercial] = useState<Commercial>(() => inputCommercial(props.initialCommercial));
  const persistedDraftRef = useRef({ intake: normalizedIntake(props.initialIntake), commercial: inputCommercial(props.initialCommercial), revision: props.initialRevision });
  const [savedIntake, setSavedIntake] = useState<Intake>(() => normalizedIntake(props.initialIntake));
  const [savedCommercial, setSavedCommercial] = useState<Commercial>(() => inputCommercial(props.initialCommercial));
  const [lease, setLease] = useState<Lease | null>(null); const [readOnly, setReadOnly] = useState(props.status !== "draft" || props.ownerId !== props.currentUserId);
  const [message, setMessage] = useState("");
  const [savedAt, setSavedAt] = useState(""); const [revision, setRevision] = useState(props.initialRevision); const [ownerId, setOwnerId] = useState(props.ownerId); const [reassignReason, setReassignReason] = useState("");
  const [files, setFiles] = useState(props.files); const [fileMessage, setFileMessage] = useState(""); const [needsTakeover, setNeedsTakeover] = useState(false); const router = useRouter();
  const [tab, setTab] = useState<WorkspaceTab>(["intake", "editor", "review", "delivery", "history"].includes(props.initialTab ?? "") ? props.initialTab as WorkspaceTab : "intake");
  const [intakeStep, setIntakeStep] = useState(1); const [actionsOpen, setActionsOpen] = useState(false); const [reassignOpen, setReassignOpen] = useState(false);
  const [stepIssues, setStepIssues] = useState<IntakeStepIssue[]>([]); const [attemptedStep, setAttemptedStep] = useState(0); const [supportingStepAcknowledged, setSupportingStepAcknowledged] = useState(false);
  const [generationOperations, setGenerationOperations] = useState<GenerationOperationView[]>([]); const [generationCandidates, setGenerationCandidates] = useState<GenerationCandidateView[]>([]);
  const [generationStarting, setGenerationStarting] = useState(false); const [generationRequestError, setGenerationRequestError] = useState(""); const generationLock = useRef(false); const recoveredGeneration = useRef(false);
  const actionsRef = useRef<HTMLDivElement>(null); const actionsTrigger = useRef<HTMLButtonElement>(null);
  const [sectionUnsaved, setSectionUnsaved] = useState(false); const sectionUnsavedRef = useRef(false);
  const [saveState, setSaveStateValue] = useState<SaveState>("clean"); const [hasUnsaved, setHasUnsaved] = useState(false); const [leaseAccess, setLeaseAccessValue] = useState<LeaseAccess>("none"); const networkOnline = useSyncExternalStore(subscribeNetwork, networkSnapshot, serverNetworkSnapshot); const [revalidating, setRevalidating] = useState(false); const [recoveryText, setRecoveryText] = useState("");
  const lastActivity = useRef(0); const editSequence = useRef(0); const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null); const savingRef = useRef(false); const dirtyRef = useRef(false); const leaseRef = useRef<Lease | null>(null); const saveStateRef = useRef<SaveState>("clean"); const leaseAccessRef = useRef<LeaseAccess>("none");
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}`;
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
    const instanceId = crypto.randomUUID(); setMessage(takeover ? "Taking over this owner session…" : "Checking edit access…");
    const r = await boundedFetch(`${endpoint}/lease`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId, takeover }) });
    const d = await r?.json().catch(() => ({}));
    if (!r?.ok || !d?.acquired || !d?.token || !d?.fence) { setLease(null); leaseRef.current = null; setLeaseAccess("none"); setReadOnly(true); setNeedsTakeover(d?.read_only_reason === "locked-by-another-session"); setMessage(d?.read_only_reason === "locked-by-another-session" ? "Another owner tab is editing. Take over to replace its lease. Unsaved text in this tab is retained for recovery." : d?.error ?? "Edit access is unavailable. The saved draft remains viewable."); return; }
    const next = { token: d.token as string, instanceId, fence: d.fence as number, ownerEpoch: d.owner_epoch as number, revision: d.revision as number }; setLease(next); leaseRef.current = next; setLeaseAccess("uncertain"); setRevision(next.revision); setReadOnly(true); setNeedsTakeover(false); markActivity();
    const latestResponse = await boundedFetch(endpoint, { cache: "no-store" });
    if (!latestResponse) { setLeaseAccess("uncertain"); setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("The lease was acquired, but current authorization and revision could not be verified. Writes remain paused."); return; }
    if (latestResponse.status === 401 || latestResponse.status === 403 || latestResponse.status === 404) {
      setLease(null); leaseRef.current = null; setLeaseAccess("none"); setReadOnly(true); clearConfidential("The current draft is no longer available."); return;
    }
    const latest = await latestResponse.json().catch(() => null);
    const proposal = latest?.proposal as Record<string, unknown> | undefined; const version = latest?.version as Record<string, unknown> | undefined;
    if (!latestResponse.ok || !proposal || !version) { setLeaseAccess("uncertain"); setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("The lease was acquired, but current authorization and revision could not be verified. Writes remain paused."); return; }
    if (proposal.owner_id !== props.currentUserId || proposal.status !== "draft" || proposal.current_version_id !== props.versionId || version.id !== props.versionId || Number(proposal.owner_epoch) !== next.ownerEpoch) {
      setLease(null); leaseRef.current = null; setLeaseAccess("none"); setReadOnly(true); clearConfidential("The assigned draft or owner epoch changed."); return;
    }
    const latestRevision = Number(version.revision);
    if (!Number.isInteger(latestRevision) || latestRevision < 0) { setLeaseAccess("uncertain"); setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage("The current draft revision could not be verified. Writes remain paused."); return; }
    const latestIntake = normalizedIntake((version.intake ?? {}) as Record<string, unknown>);
    const latestCommercial = inputCommercial((version.commercial ?? {}) as Record<string, unknown>);
    rememberSaved(latestIntake, latestCommercial, latestRevision);
    next.revision = latestRevision; setRevision(latestRevision); setLeaseAccess("active");
    if (dirtyRef.current) {
      const decision = decideDraftRecovery({ authenticated: true, activeMembership: true, assignedOwner: true, editableDraft: true, leaseValid: true, hasUnsaved: true, expectedRevision: d.revision as number, latestRevision, localMatchesLatest: sameDraft(intake, commercial, latestIntake, latestCommercial) });
      if (decision === "already-committed" || decision === "clean") {
        setIntake(latestIntake); setCommercial(latestCommercial); setReadOnly(false); dirtyRef.current = false; setHasUnsaved(false); setRecoveryText(""); setSaveState("clean"); setMessage("The latest committed draft matches these fields. No duplicate write was made."); router.refresh(); return;
      }
      if (decision === "conflict") { setReadOnly(true); setSaveState("conflict"); setMessage("A newer committed revision differs from your unsaved draft. No overwrite was attempted. Copy your changes or load the latest draft to compare."); return; }
      setReadOnly(false); setSaveState("dirty"); setMessage("Authorization, lease ownership and revision are verified. Retrying the retained draft with revision protection."); return;
    }
    setIntake(latestIntake); setCommercial(latestCommercial); setReadOnly(false); setSaveState("clean"); setMessage("Editing started. Changes save automatically."); router.refresh();
  }, [clearConfidential, commercial, endpoint, intake, markActivity, props.currentUserId, props.versionId, rememberSaved, router, setLeaseAccess, setSaveState]);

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

  const loseLease = useCallback(async (reason: string, forceClear = false) => {
    savingRef.current = false; setLease(null); leaseRef.current = null; setLeaseAccess("none"); setReadOnly(true); setNeedsTakeover(false);
    if (forceClear) { clearConfidential(reason); return; }
    const accessCheck = await boundedFetch(endpoint, { cache: "no-store" });
    if (!accessCheck) { setLeaseAccess("uncertain"); if (dirtyRef.current) setSaveState("uncertain"); setMessage(`${reason} Access could not be checked yet. Unsaved text is retained, and protected writes remain paused.`); return; }
    if (accessCheck.status === 401 || accessCheck.status === 403 || accessCheck.status === 404) { clearConfidential(reason); return; }
    const latest = await accessCheck.json().catch(() => null); const proposal = latest?.proposal as Record<string, unknown> | undefined;
    if (!accessCheck.ok || !proposal) { setLeaseAccess("uncertain"); if (dirtyRef.current) setSaveState("uncertain"); setMessage(`${reason} Access could not be verified. Unsaved text is retained and writes remain paused.`); return; }
    if (proposal.owner_id !== props.currentUserId || proposal.status !== "draft") { clearConfidential(reason); return; }
    setLeaseAccess("none"); setSaveState(dirtyRef.current ? "uncertain" : "clean"); setMessage(`${reason} The lease ended, but your authorized draft access remains. Unsaved text is retained. Copy it or resume editing after checking the latest revision.`);
  }, [clearConfidential, endpoint, props.currentUserId, setLeaseAccess, setSaveState]);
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
        loseLease("The server confirmed that this editing lease expired or was replaced."); return;
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, [lease, endpoint, props.versionId, loseLease, setLeaseAccess, setSaveState]);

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
    current.revision = data.revision; setRevision(data.revision); rememberSaved(snapshotIntake, inputCommercial(snapshotCommercial), data.revision); dirtyRef.current = editSequence.current !== sequence; setHasUnsaved(dirtyRef.current); if (!dirtyRef.current) setRecoveryText(""); setSavedAt(data.savedAt); setSaveState(dirtyRef.current ? "dirty" : "clean"); setMessage(dirtyRef.current ? "A previous revision saved; newer changes remain unsaved." : "All changes saved.");
    return !dirtyRef.current;
  }, [commercial, endpoint, intake, loseLease, networkOnline, props.versionId, readOnly, rememberSaved, setLeaseAccess, setSaveState]);
  useEffect(() => { if (!lease || readOnly || !networkOnline || leaseAccess !== "active" || saveState !== "dirty") return; if (saveTimer.current) clearTimeout(saveTimer.current); saveTimer.current = setTimeout(() => void save(), 1100); return () => { if (saveTimer.current) clearTimeout(saveTimer.current); }; }, [lease, leaseAccess, networkOnline, readOnly, intake, commercial, save, saveState]);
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
        loseLease("The server confirmed that this editing lease expired or was replaced."); return;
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
          const nextSavedIntake = normalizedIntake((latestVersion.intake ?? {}) as Record<string, unknown>); const nextSavedCommercial = inputCommercial((latestVersion.commercial ?? {}) as Record<string, unknown>); current.revision = latestRevision; setRevision(latestRevision); setIntake(nextSavedIntake); setCommercial(nextSavedCommercial); rememberSaved(nextSavedIntake, nextSavedCommercial, latestRevision); dirtyRef.current = false; setHasUnsaved(false); setRecoveryText(""); setReadOnly(false); setSaveState("clean"); setSavedAt(String(latestVersion.updated_at ?? "")); setMessage("The earlier save is confirmed in the latest committed revision. No duplicate write was made."); router.refresh(); return;
        }
        setSaveState("conflict"); setMessage("A newer committed revision differs from your unsaved text. No overwrite was attempted. Copy your changes or load the latest draft to compare."); return;
      }
      if (latestRevision < current.revision) { setReadOnly(true); setSaveState(dirtyRef.current ? "conflict" : "clean"); setMessage("The server revision is older than this lease checkpoint. No save was attempted; reload the latest committed draft."); return; }
      if (!dirtyRef.current || sameDraft(intake, commercial, (latestVersion.intake ?? {}) as Record<string, unknown>, (latestVersion.commercial ?? {}) as Record<string, unknown>)) {
        const nextSavedIntake = normalizedIntake((latestVersion.intake ?? {}) as Record<string, unknown>); const nextSavedCommercial = inputCommercial((latestVersion.commercial ?? {}) as Record<string, unknown>); rememberSaved(nextSavedIntake, nextSavedCommercial, latestRevision); setIntake(nextSavedIntake); setCommercial(nextSavedCommercial); current.revision = latestRevision; setRevision(latestRevision); dirtyRef.current = false; setHasUnsaved(false); setRecoveryText(""); setReadOnly(false); setSaveState("clean"); setSavedAt(String(latestVersion.updated_at ?? "")); setMessage("The current fields already match the committed draft."); router.refresh(); return;
      }
      setReadOnly(false); setSaveState("dirty"); setMessage("Lease and revision verified. Retrying this draft with the current revision check."); await save();
    } finally { setRevalidating(false); }
  }, [commercial, endpoint, intake, loseLease, networkOnline, props.versionId, rememberSaved, revalidating, router, save, setLeaseAccess, setSaveState]);

  const loadLatest = useCallback(async () => {
    if (!networkOnline || !navigator.onLine) { setMessage("Reconnect before loading the latest committed draft."); return; }
    if (savingRef.current) { setMessage("Wait for the current save request to settle before loading another revision."); return; }
    if (dirtyRef.current && !confirm("Discard the unsaved in-memory changes and load the latest committed draft?")) return;
    const response = await boundedFetch(endpoint, { cache: "no-store" });
    if (!response?.ok) { setMessage("The latest committed draft could not be loaded. Your current text remains unsaved in this tab."); return; }
    const latest = await response.json().catch(() => null); const proposal = latest?.proposal as Record<string, unknown> | undefined; const version = latest?.version as Record<string, unknown> | undefined;
    if (!proposal || proposal.owner_id !== props.currentUserId || proposal.status !== "draft") { await loseLease("Your assigned edit access ended.", true); return; }
    if (!version || version.id !== props.versionId || !Number.isInteger(Number(version.revision))) { setMessage("The current version changed. Refresh the page to open the latest version."); return; }
    const latestIntake = normalizedIntake((version.intake ?? {}) as Record<string, unknown>); const latestCommercial = inputCommercial((version.commercial ?? {}) as Record<string, unknown>); const latestRevision = Number(version.revision);
    setIntake(latestIntake); setCommercial(latestCommercial); setRevision(latestRevision); rememberSaved(latestIntake, latestCommercial, latestRevision);
    if (leaseRef.current && leaseAccessRef.current === "active") leaseRef.current.revision = Number(version.revision);
    dirtyRef.current = false; setHasUnsaved(false); editSequence.current += 1; setSaveState("clean"); setSavedAt(String(version.updated_at ?? "")); setRecoveryText(""); setMessage("Loaded the latest committed draft. No save was made.");
  }, [endpoint, loseLease, networkOnline, props.currentUserId, props.versionId, rememberSaved, setSaveState]);

  function updateIntake(key: string, value: string) { markEdited(); setIntake((previous) => ({ ...previous, [key]: value })); if (attemptedStep === intakeStep) setStepIssues(validateIntakeStep(intakeStep, { ...intake, [key]: value }, commercial, files)); }
  async function reassign(event: React.FormEvent<HTMLFormElement>) { event.preventDefault(); if ((dirtyRef.current || sectionUnsavedRef.current || lease) && !confirm("Reassignment revokes the current edit lease. Copy any unsaved changes first if you need them. Continue?")) return; const response = await fetch(endpoint, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ownerId, reason: reassignReason }) }); const data = await response.json(); if (!response.ok) setMessage(data.error ?? "Ownership change failed."); else loseLease("Owner changed and the prior lease was revoked."); }
  async function archive() { if (!confirm(dirtyRef.current || sectionUnsavedRef.current ? "Archive this draft and discard its unsaved in-memory changes?" : "Archive this draft? The current edit lease will be revoked.")) return; const r = await fetch(endpoint, { method: "DELETE" }); const d = await r.json(); if (!r.ok) setMessage(d.error ?? "Archive failed."); else loseLease("Draft archived and editing stopped."); }
  async function releaseLease() { if (!lease) return; if ((dirtyRef.current || sectionUnsavedRef.current) && !confirm("Release the lease and discard unsaved changes? Copy them first if you need them.")) return; const r = await fetch(`${endpoint}/lease`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence }) }).catch(() => null); if (!r?.ok) { setLeaseAccess("uncertain"); setMessage("Lease release could not be confirmed. Verify access before continuing."); return; } loseLease("Edit lease released."); }
  async function refreshFiles() { const r = await fetch(`${endpoint}/files`, { cache: "no-store" }); const d = await r.json().catch(() => ({})); if (r.ok) setFiles(d.files); }
  async function uploadFile(file?: File) { if (!file || !lease) return; if (files.length >= 5) { setFileMessage("Remove a file before adding another; drafts allow five supporting files."); return; } setFileMessage("Uploading privately and extracting bounded text…"); const body = new FormData(); body.set("file", file); body.set("versionId", props.versionId); body.set("instanceId", lease.instanceId); body.set("token", lease.token); body.set("fence", String(lease.fence)); body.set("ownerEpoch", String(lease.ownerEpoch)); const r = await fetch(`${endpoint}/files`, { method: "POST", body }).catch(() => null); const d = await r?.json().catch(() => ({})); if (!r?.ok) { setFileMessage(d?.error ?? "Upload failed. Any reserved record remains visible for cleanup."); await refreshFiles(); return; } setFiles((current) => [...current, { id: d.fileId, original_name: d.name, state: "ready", extraction_error: null, byte_size: file.size }]); setFileMessage("File stored privately and text extraction completed."); }
  async function removeFile(fileId: string) { if (!lease || !confirm("Remove this supporting file from the draft?")) return; const r = await fetch(`${endpoint}/files/${fileId}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch }) }); const d = await r.json(); if (!r.ok) setFileMessage(d.error ?? "File removal failed; its record was retained."); else { setFiles((current) => current.filter((file) => file.id !== fileId)); setFileMessage("File and metadata removed."); } }
  function updateCommercial(next: Commercial) { markEdited(); setCommercial(next); if (attemptedStep === intakeStep) setStepIssues(validateIntakeStep(intakeStep, intake, next, files)); }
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
  const saveLabel = sectionUnsaved ? "Proposal section edits are unsaved" : !networkOnline ? (hasUnsaved ? "Offline · unsaved changes" : "Offline") : leaseAccess === "uncertain" ? (hasUnsaved ? "Save status uncertain" : "Editing access needs verification") : saveState === "saving" ? "Saving changes…" : saveState === "dirty" ? "Unsaved changes" : saveState === "conflict" ? "Newer revision · manual recovery needed" : saveState === "invalid" ? "Unsaved changes need correction" : savedAt ? `Saved at ${new Date(savedAt).toLocaleTimeString()}` : lease ? "Saved" : "Editing has not started";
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
    const issues = validateIntakeStep(step, intake, commercial, files);
    setAttemptedStep(step);
    setStepIssues(issues);
    return issues;
  }
  async function continueFromStep(acknowledgeDocuments = false) {
    if (intakeStep >= 5) return;
    if (!fieldsDisabled) {
      const issues = showStepIssues(intakeStep);
      if (issues.length) { setMessage(issues[0]?.message ?? "Complete the required fields in this step before continuing."); return; }
    } else if (!intakeStepIsValid(intakeStep, savedIntake, savedCommercial, files) && intakeStep < 4) {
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
  function confirmLeaveUnsaved() {
    if (!hasPendingChanges) return true;
    return confirm("You have unsaved changes. Leave this view without saving?");
  }
  function changeTab(next: WorkspaceTab) {
    if (next === tab) return;
    if (!confirmLeaveUnsaved()) return;
    setTab(next);
  }
  function changeStep(next: number) {
    if (next === intakeStep) return;
    if (next < intakeStep) {
      if (!fieldsDisabled && dirtyRef.current) {
        void persistThen(() => { setStepIssues([]); setIntakeStep(next); }, true);
        return;
      }
      if (!confirmLeaveUnsaved()) return;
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
        files,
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
    setGenerationOperations(data.operations);
    setGenerationCandidates(data.candidates);
    if (!recoveredGeneration.current && shouldRecoverIntakeGeneration(data.operations, data.candidates)) {
      recoveredGeneration.current = true;
      setTab("intake");
      setIntakeStep(5);
      setSupportingStepAcknowledged(true);
    }
    return data as { operations: GenerationOperationView[]; candidates: GenerationCandidateView[] };
  }, [endpoint]);
  useEffect(() => {
    const initial = window.setTimeout(() => { void loadGeneration(); }, 0);
    const timer = window.setInterval(() => {
      if (generationOperations.some((operation) => isGenerationBusy(operation.status))) void loadGeneration();
    }, 1500);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, [generationOperations, loadGeneration]);
  const recoveredGenerationPhase = intakeGenerationPhase(generationOperations, generationCandidates);
  const generationPhase = generationStarting ? "loading" : generationRequestError && recoveredGenerationPhase === "idle" ? "failure" : recoveredGenerationPhase;
  const latestGeneration = latestFullGeneration(generationOperations);
  const busyGenerationStatus = latestGeneration?.status ?? generationOperations.find((operation) => isGenerationBusy(operation.status))?.status;
  const generationMessage = generationPhase === "loading"
    ? generationProgressMessage(generationStarting && !isGenerationBusy(busyGenerationStatus) ? "queued" : busyGenerationStatus)
    : generationPhase === "failure"
      ? (generationRequestError && recoveredGenerationPhase === "idle" ? generationRequestError : generationFailureMessage(latestGeneration))
      : generationPhase === "success"
        ? "Your proposal is ready for review!"
        : generationRequestError;
  async function generateProposal() {
    if (generationLock.current || generationStarting || generationOperations.some((operation) => isGenerationBusy(operation.status))) {
      setIntakeStep(5);
      return;
    }
    const invalid = firstInvalidIntakeStep(intake, commercial, files);
    if (invalid || !supportingStepAcknowledged) {
      const target = invalid ?? 4;
      setIntakeStep(target);
      setAttemptedStep(target);
      setStepIssues(validateIntakeStep(target, intake, commercial, files));
      setMessage(invalid ? "Complete and save the required intake steps before generating." : "Continue from supporting material before generating. Documents remain optional.");
      return;
    }
    if (!leaseRef.current || leaseAccess !== "active" || fieldsDisabled || sectionUnsavedRef.current) {
      setGenerationRequestError("Save all pending edits and confirm editing access before generation.");
      return;
    }
    generationLock.current = true;
    setGenerationStarting(true);
    setGenerationRequestError("");
    try {
      const saved = dirtyRef.current ? await save() : true;
      if (!saved || !leaseRef.current) { setGenerationRequestError("Save this draft before generating."); return; }
      const current = leaseRef.current;
      const response = await boundedFetch(`${endpoint}/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: current.instanceId, token: current.token, fence: current.fence, ownerEpoch: current.ownerEpoch, expectedRevision: current.revision, requestKey: crypto.randomUUID(), kind: "generate_full", editorialInstruction: "" }) });
      const data = await response?.json().catch(() => ({}));
      if (!response?.ok) {
        const error = data?.error ?? "Generation could not be queued. No proposal content was changed.";
        setGenerationRequestError(error);
        return;
      }
      await loadGeneration();
    } finally { generationLock.current = false; setGenerationStarting(false); }
  }
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current && !sectionUnsavedRef.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);
  useEffect(() => {
    if (!actionsOpen) return;
    const onPointer = (event: PointerEvent) => { if (!actionsRef.current?.contains(event.target as Node)) setActionsOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { setActionsOpen(false); actionsTrigger.current?.focus(); } };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [actionsOpen]);
  return <div className="proposal-workspace">
    <header className="workspace-hero">
      <div>
        <div className="hero-meta"><span className="mono-ref">{proposalReference(props.proposalId)}</span><span>Version {props.versionNo}</span><span className={`status-chip status-${props.status}`}>{statusLabel(props.status)}</span></div>
        <h1>{props.title}</h1>
        <p>{props.clientName} · Owner: {props.ownerName || "Assigned owner"} · Reviewer: {props.reviewerName || "Not assigned"}</p>
      </div>
      <div className="hero-actions">
        <span className={`save-badge${saveState === "dirty" || hasPendingChanges ? " is-unsaved" : ""}${!lease && readOnly ? " is-readonly" : ""}`}>{readOnly && hasUnsaved ? saveLabel : readOnly && !lease ? "Read-only · editing has not started" : saveLabel}</span>
        {props.ownerId === props.currentUserId && props.status === "draft" && !lease && <button type="button" className="primary-button" disabled={!networkOnline || revalidating} onClick={() => void acquire(false)}>{hasUnsaved ? "Resume editing" : "Start editing"}</button>}
        {needsTakeover && <button type="button" className="secondary-button" onClick={() => { if (confirm("Take over this owner's other tab? Any unsaved changes in that tab may be lost.")) void acquire(true); }}>Take over editing</button>}
        {lease && leaseAccess === "active" && <button type="button" className="secondary-button" onClick={() => void releaseLease()}>Stop editing</button>}
        {lease && leaseAccess !== "active" && <button type="button" className="primary-button" disabled={!networkOnline || revalidating} onClick={() => void retrySave()}>{revalidating ? "Checking access…" : "Verify editing access"}</button>}
        {props.status === "draft" && props.ownerId === props.currentUserId && <button type="button" className={lease ? "secondary-button" : "quiet-button"} onClick={() => changeTab("review")}>Submit for review</button>}
        {(props.canReassign || props.status === "draft") && <div className="actions-menu" ref={actionsRef}>
          <button ref={actionsTrigger} type="button" className="quiet-button" aria-haspopup="menu" aria-expanded={actionsOpen} onClick={() => setActionsOpen((open) => !open)}>More actions</button>
          {actionsOpen && <div className="actions-dropdown" role="menu">
            {props.canReassign && <button type="button" role="menuitem" onClick={() => { setActionsOpen(false); setReassignOpen(true); }}>Reassign owner</button>}
            {props.status === "draft" && <button type="button" role="menuitem" className="is-danger" onClick={() => { setActionsOpen(false); void archive(); }}>Archive proposal</button>}
          </div>}
        </div>}
      </div>
    </header>
    {message ? <p className="editor-message" role="status">{message}</p> : null}
    {hasUnsaved && saveState !== "clean" && <div className="recovery-callout"><strong>{saveState === "conflict" ? "A newer revision needs your review." : saveState === "uncertain" ? "Unsaved changes are held in this tab." : saveState === "invalid" ? "These changes are not saved yet." : "Unsaved changes."}</strong><p>{leaseAccess === "active" ? "Copy your draft or load the latest saved version." : "Writes are paused until editing access is verified."}</p><button type="button" className="quiet-button" onClick={() => void copyRecovery()}>Copy unsaved draft data</button>{networkOnline && <button type="button" className="quiet-button" onClick={() => void loadLatest()}>Compare / load latest saved draft</button>}{recoveryText && <label>Recovery copy<textarea readOnly rows={8} value={recoveryText} onFocus={(event) => event.currentTarget.select()} /></label>}</div>}
    <div className="workspace-tabs" role="tablist" aria-label="Proposal workspace">
      {([["intake", "Intake"], ["editor", "Editor"], ["review", "Review"], ["delivery", "Delivery"], ["history", "History"]] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "is-active" : ""} onClick={() => changeTab(id)}>{label}</button>)}
    </div>
    {tab === "intake" && <IntakeWizard orgId={props.orgId} proposalId={props.proposalId} step={intakeStep} onStep={changeStep} intake={intake} commercial={commercial} savedIntake={savedIntake} savedCommercial={savedCommercial} supportingStepAcknowledged={supportingStepAcknowledged} disabled={fieldsDisabled} canSave={!fieldsDisabled} files={files} fileMessage={fileMessage} issues={stepIssues} generationPhase={generationPhase} generationMessage={generationMessage} generationBusy={generationStarting || generationOperations.some((operation) => isGenerationBusy(operation.status))} canGenerate={!fieldsDisabled && Boolean(lease) && leaseAccess === "active" && !sectionUnsaved && supportingStepAcknowledged && firstInvalidIntakeStep(intake, commercial, files) === null} onIntake={updateIntake} onCommercial={updateCommercial} onSaveContinue={() => void continueFromStep()} onContinueWithoutDocuments={() => void continueFromStep(true)} onUpload={(file) => void uploadFile(file)} onRemoveFile={(fileId) => void removeFile(fileId)} onGenerate={() => void generateProposal()} onOpenEditor={() => changeTab("editor")} onImport={applyImportedIntake} />}
    {tab === "editor" && <GenerationPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} initialDocument={props.initialDocument} revision={revision} lease={lease} leaseActive={leaseAccess === "active" && networkOnline} disabled={fieldsDisabled || hasUnsaved} files={files} gaps={props.gaps ?? []} intake={intake} commercial={commercial} onRevision={(next) => { setRevision(next); persistedDraftRef.current = { ...persistedDraftRef.current, revision: next }; if (leaseRef.current) leaseRef.current.revision = next; }} onUnsavedChange={markSectionUnsaved} onOpenIntake={() => { changeTab("intake"); setIntakeStep(3); }} />}
    {tab === "review" && <div className="review-layout"><section className="document-preview"><h2>Draft preview</h2>{(props.initialDocument.sections ?? []).length ? props.initialDocument.sections.map((section) => <article key={section.key}><h3>{section.key.replaceAll("_", " ")}</h3><p>{section.body}</p></article>) : <p className="empty-state">Generate and accept proposal sections before submitting.</p>}</section><aside>{props.status === "draft" && props.ownerId === props.currentUserId ? <SubmissionPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} revision={revision} ownerEpoch={props.ownerEpoch} lease={lease} canSubmit={canSubmit} pendingChanges={hasUnsaved || sectionUnsaved} /> : <section className="team-section"><h2>Review</h2><p>Only the assigned owner can submit this draft.</p></section>}</aside></div>}
    {tab === "delivery" && <div className="review-layout"><section className="team-section"><h2>Delivery</h2></section><aside>{props.status === "draft" && props.ownerId === props.currentUserId && <DeliveryPreferencesPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} contactEmail={props.contactEmail} lease={lease} leaseActive={leaseAccess === "active" && networkOnline} canSave={!hasUnsaved && !sectionUnsaved && saveState === "clean"} revision={revision} onRevision={(next) => { setRevision(next); persistedDraftRef.current = { ...persistedDraftRef.current, revision: next }; if (leaseRef.current) leaseRef.current.revision = next; setLease((current) => current ? { ...current, revision: next } : current); }} />}</aside></div>}
    {tab === "history" && <section className="team-section"><h2>Version history</h2>{history.length ? history.map((item) => <div className="file-row" key={String(item.versionId)}><strong>Version {String(item.versionNo)}</strong><small>{statusLabel(String(item.status ?? ""))} · revision {String(item.revision ?? "")}</small></div>) : <p className="empty-state">No earlier submitted versions.</p>}</section>}
    <AppDialog title="Reassign owner" open={reassignOpen} onClose={() => setReassignOpen(false)}>
      <form className="dialog-form" onSubmit={(event) => { void reassign(event); setReassignOpen(false); }}>
        <label>Active teammate<select value={ownerId} onChange={(event) => setOwnerId(event.target.value)}>{props.members.map((member) => <option value={member.user_id} key={member.user_id}>{member.full_name || member.email} · {member.role}</option>)}</select></label>
        <label><span>Reason <span className="required-mark">*</span></span><textarea required minLength={8} maxLength={500} value={reassignReason} onChange={(event) => setReassignReason(event.target.value)} /></label>
        <div className="dialog-actions"><button type="button" className="quiet-button" onClick={() => setReassignOpen(false)}>Cancel</button><button className="primary-button">Confirm reassignment</button></div>
      </form>
    </AppDialog>
  </div>;
}
