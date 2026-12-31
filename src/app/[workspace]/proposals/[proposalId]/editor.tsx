"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { decideDraftRecovery } from "@/lib/proposals/recovery";
import { sameDraftSnapshot } from "@/lib/proposals/editor-state";
import { GenerationPanel } from "./generation-panel";
import { SubmissionPanel } from "./submission-panel";
import { DeliveryPreferencesPanel } from "./delivery-preferences-panel";
import type { ProposalDocument } from "@/lib/db/database.types";
type Intake = Record<string, string>;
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
const intakeFields: [string, string, string][] = [
  ["client_name", "Client contact name", "text"], ["client_email", "Client email", "email"], ["company_name", "Company name", "text"], ["date_of_call", "Date of call", "date"],
  ["client_needs_summary", "Summary of client needs", "area"], ["project_scope", "Project scope", "area"], ["goals_and_objectives", "Goals and objectives", "area"],
  ["recommended_services", "Recommended services or deliverables", "area"], ["proposed_timeline", "Proposed timeline", "area"], ["estimated_pricing", "Estimated pricing notes", "area"],
];
function normalizedIntake(value: Record<string, unknown>): Intake { return Object.fromEntries(intakeFields.map(([key]) => [key, String(value[key] ?? "")])); }
function sameDraft(leftIntake: Intake, leftCommercial: Commercial, rightIntake: Record<string, unknown>, rightCommercial: Record<string, unknown>) {
  return sameDraftSnapshot({ intake: normalizedIntake(leftIntake), commercial: inputCommercial(leftCommercial) }, { intake: normalizedIntake(rightIntake), commercial: inputCommercial(rightCommercial) });
}
export function DraftEditor(props: { orgId: string; proposalId: string; workspace: string; currentUserId: string; ownerId: string; ownerEpoch: number; status: string; versionId: string; initialRevision: number; initialIntake: Record<string, unknown>; initialCommercial: Record<string, unknown>; initialDocument: ProposalDocument; members: { user_id: string; email: string; full_name: string; role: string; status: string }[]; canReassign: boolean; contactEmail: string; files: { id: string; original_name: string; state: string; extraction_error: string | null; byte_size: number }[] }) {
  const [intake, setIntake] = useState<Intake>(() => normalizedIntake(props.initialIntake));
  const [commercial, setCommercial] = useState<Commercial>(() => inputCommercial(props.initialCommercial));
  const persistedDraftRef = useRef({ intake: normalizedIntake(props.initialIntake), commercial: inputCommercial(props.initialCommercial), revision: props.initialRevision });
  const [lease, setLease] = useState<Lease | null>(null); const [readOnly, setReadOnly] = useState(props.status !== "draft" || props.ownerId !== props.currentUserId);
  const [message, setMessage] = useState(props.status !== "draft" ? `This ${props.status.replaceAll("_", " ")} version is immutable and read-only.` : props.ownerId !== props.currentUserId ? "Only the assigned owner can edit. You can view the saved draft." : "Start editing to request the exclusive draft lease.");
  const [savedAt, setSavedAt] = useState(""); const [revision, setRevision] = useState(props.initialRevision); const [ownerId, setOwnerId] = useState(props.ownerId); const [reassignReason, setReassignReason] = useState("");
  const [files, setFiles] = useState(props.files); const [fileMessage, setFileMessage] = useState(""); const [needsTakeover, setNeedsTakeover] = useState(false); const router = useRouter();
  const [sectionUnsaved, setSectionUnsaved] = useState(false); const sectionUnsavedRef = useRef(false);
  const [saveState, setSaveStateValue] = useState<SaveState>("clean"); const [hasUnsaved, setHasUnsaved] = useState(false); const [leaseAccess, setLeaseAccessValue] = useState<LeaseAccess>("none"); const networkOnline = useSyncExternalStore(subscribeNetwork, networkSnapshot, serverNetworkSnapshot); const [revalidating, setRevalidating] = useState(false); const [recoveryText, setRecoveryText] = useState("");
  const lastActivity = useRef(0); const editSequence = useRef(0); const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null); const savingRef = useRef(false); const dirtyRef = useRef(false); const leaseRef = useRef<Lease | null>(null); const saveStateRef = useRef<SaveState>("clean"); const leaseAccessRef = useRef<LeaseAccess>("none");
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}`;
  const setSaveState = useCallback((value: SaveState) => { saveStateRef.current = value; setSaveStateValue(value); }, []);
  const setLeaseAccess = useCallback((value: LeaseAccess) => { leaseAccessRef.current = value; setLeaseAccessValue(value); }, []);
  const markSectionUnsaved = useCallback((value: boolean) => { sectionUnsavedRef.current = value; setSectionUnsaved(value); }, []);
  const markActivity = useCallback(() => { lastActivity.current = Date.now(); }, []);
  const markEdited = useCallback(() => { markActivity(); editSequence.current += 1; dirtyRef.current = true; setHasUnsaved(true); setRecoveryText(""); setSaveState("dirty"); setMessage("Unsaved changes. Autosave is pending."); }, [markActivity, setSaveState]);
  const clearConfidential = useCallback((reason: string) => {
    dirtyRef.current = false; setHasUnsaved(false); editSequence.current += 1; setSaveState("clean"); setRecoveryText(""); setIntake(normalizedIntake(props.initialIntake)); setCommercial(inputCommercial(props.initialCommercial)); setRevision(props.initialRevision);
    persistedDraftRef.current = { intake: normalizedIntake(props.initialIntake), commercial: inputCommercial(props.initialCommercial), revision: props.initialRevision };
    setMessage(`${reason} Authorized draft access ended. Confidential in-memory content was cleared.`); router.refresh();
  }, [props.initialCommercial, props.initialIntake, props.initialRevision, router, setSaveState]);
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
    persistedDraftRef.current = { intake: latestIntake, commercial: latestCommercial, revision: latestRevision };
    next.revision = latestRevision; setRevision(latestRevision); setLeaseAccess("active");
    if (dirtyRef.current) {
      const decision = decideDraftRecovery({ authenticated: true, activeMembership: true, assignedOwner: true, editableDraft: true, leaseValid: true, hasUnsaved: true, expectedRevision: d.revision as number, latestRevision, localMatchesLatest: sameDraft(intake, commercial, latestIntake, latestCommercial) });
      if (decision === "already-committed" || decision === "clean") {
        setIntake(latestIntake); setCommercial(latestCommercial); setReadOnly(false); dirtyRef.current = false; setHasUnsaved(false); setRecoveryText(""); setSaveState("clean"); setMessage("The latest committed draft matches these fields. No duplicate write was made."); router.refresh(); return;
      }
      if (decision === "conflict") { setReadOnly(true); setSaveState("conflict"); setMessage("A newer committed revision differs from your unsaved draft. No overwrite was attempted. Copy your changes or load the latest draft to compare."); return; }
      setReadOnly(false); setSaveState("dirty"); setMessage("Authorization, lease ownership and revision are verified. Retrying the retained draft with revision protection."); return;
    }
    setIntake(latestIntake); setCommercial(latestCommercial); setReadOnly(false); setSaveState("clean"); setMessage("You have the exclusive edit lease on the latest committed revision. Changes save automatically."); router.refresh();
  }, [clearConfidential, commercial, endpoint, intake, markActivity, props.currentUserId, props.versionId, router, setLeaseAccess, setSaveState]);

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
    persistedDraftRef.current = { intake: normalizedIntake(props.initialIntake), commercial: inputCommercial(props.initialCommercial), revision: props.initialRevision };
  }, [props.initialCommercial, props.initialIntake, props.initialRevision, readOnly]);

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
    const current = leaseRef.current; if (!current || readOnly || !networkOnline || leaseAccessRef.current !== "active" || saveStateRef.current !== "dirty" || !dirtyRef.current || savingRef.current) return;
    savingRef.current = true; setSaveState("saving"); const sequence = editSequence.current; const snapshotIntake = { ...intake }; const snapshotCommercial = { ...commercial };
    const persisted = persistedDraftRef.current;
    if (sameDraft(snapshotIntake, snapshotCommercial, persisted.intake, persisted.commercial)) {
      savingRef.current = false; dirtyRef.current = false; setHasUnsaved(false); setRecoveryText(""); setSaveState("clean"); setMessage("These fields match the last verified saved draft. No duplicate save or revision was created."); return;
    }
    const response = await boundedFetch(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: current.instanceId, token: current.token, fence: current.fence, ownerEpoch: current.ownerEpoch, expectedRevision: current.revision, intake: snapshotIntake, commercial: snapshotCommercial }) });
    const data = await response?.json().catch(() => ({})); savingRef.current = false;
    if (leaseRef.current !== current) return;
    if (!response?.ok) {
      if (response?.status === 400) { setSaveState("invalid"); setMessage(data?.error ?? "This field needs attention before it can be saved."); return; }
      if (response?.status === 401) { loseLease(data?.error ?? "Editing access was denied."); return; }
      setLeaseAccess("uncertain"); setSaveState("uncertain"); setMessage(data?.error ?? "Could not confirm the save. Your text is still unsaved; verify the lease before retrying."); return;
    }
    if (!Number.isInteger(data?.revision) || data.revision < current.revision) { setLeaseAccess("uncertain"); setSaveState("uncertain"); setMessage("The server response did not confirm a revision. Verify the lease and compare the latest saved draft."); return; }
    current.revision = data.revision; setRevision(data.revision); persistedDraftRef.current = { intake: snapshotIntake, commercial: inputCommercial(snapshotCommercial), revision: data.revision }; dirtyRef.current = editSequence.current !== sequence; setHasUnsaved(dirtyRef.current); if (!dirtyRef.current) setRecoveryText(""); setSavedAt(data.savedAt); setSaveState(dirtyRef.current ? "dirty" : "clean"); setMessage(dirtyRef.current ? "A previous revision saved; newer changes remain unsaved." : "All changes saved.");
  }, [commercial, endpoint, intake, loseLease, networkOnline, props.versionId, readOnly, setLeaseAccess, setSaveState]);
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
          const savedIntake = normalizedIntake((latestVersion.intake ?? {}) as Record<string, unknown>); const savedCommercial = inputCommercial((latestVersion.commercial ?? {}) as Record<string, unknown>); current.revision = latestRevision; setRevision(latestRevision); setIntake(savedIntake); setCommercial(savedCommercial); persistedDraftRef.current = { intake: savedIntake, commercial: savedCommercial, revision: latestRevision }; dirtyRef.current = false; setHasUnsaved(false); setRecoveryText(""); setReadOnly(false); setSaveState("clean"); setSavedAt(String(latestVersion.updated_at ?? "")); setMessage("The earlier save is confirmed in the latest committed revision. No duplicate write was made."); router.refresh(); return;
        }
        setSaveState("conflict"); setMessage("A newer committed revision differs from your unsaved text. No overwrite was attempted. Copy your changes or load the latest draft to compare."); return;
      }
      if (latestRevision < current.revision) { setReadOnly(true); setSaveState(dirtyRef.current ? "conflict" : "clean"); setMessage("The server revision is older than this lease checkpoint. No save was attempted; reload the latest committed draft."); return; }
      if (!dirtyRef.current || sameDraft(intake, commercial, (latestVersion.intake ?? {}) as Record<string, unknown>, (latestVersion.commercial ?? {}) as Record<string, unknown>)) {
        const savedIntake = normalizedIntake((latestVersion.intake ?? {}) as Record<string, unknown>); const savedCommercial = inputCommercial((latestVersion.commercial ?? {}) as Record<string, unknown>); persistedDraftRef.current = { intake: savedIntake, commercial: savedCommercial, revision: latestRevision }; setIntake(savedIntake); setCommercial(savedCommercial); current.revision = latestRevision; setRevision(latestRevision); dirtyRef.current = false; setHasUnsaved(false); setRecoveryText(""); setReadOnly(false); setSaveState("clean"); setSavedAt(String(latestVersion.updated_at ?? "")); setMessage("The current fields already match the committed draft."); router.refresh(); return;
      }
      setReadOnly(false); setSaveState("dirty"); setMessage("Lease and revision verified. Retrying this draft with the current revision check."); await save();
    } finally { setRevalidating(false); }
  }, [commercial, endpoint, intake, loseLease, networkOnline, props.versionId, revalidating, router, save, setLeaseAccess, setSaveState]);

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
    setIntake(latestIntake); setCommercial(latestCommercial); setRevision(latestRevision); persistedDraftRef.current = { intake: latestIntake, commercial: latestCommercial, revision: latestRevision };
    if (leaseRef.current && leaseAccessRef.current === "active") leaseRef.current.revision = Number(version.revision);
    dirtyRef.current = false; setHasUnsaved(false); editSequence.current += 1; setSaveState("clean"); setSavedAt(String(version.updated_at ?? "")); setRecoveryText(""); setMessage("Loaded the latest committed draft. No save was made.");
  }, [endpoint, loseLease, networkOnline, props.currentUserId, props.versionId, setSaveState]);

  function updateIntake(key: string, value: string) { markEdited(); setIntake((previous) => ({ ...previous, [key]: value })); }
  async function reassign(event: React.FormEvent<HTMLFormElement>) { event.preventDefault(); if ((dirtyRef.current || sectionUnsavedRef.current || lease) && !confirm("Reassignment revokes the current edit lease. Copy any unsaved changes first if you need them. Continue?")) return; const response = await fetch(endpoint, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ownerId, reason: reassignReason }) }); const data = await response.json(); if (!response.ok) setMessage(data.error ?? "Ownership change failed."); else loseLease("Owner changed and the prior lease was revoked."); }
  async function archive() { if (!confirm(dirtyRef.current || sectionUnsavedRef.current ? "Archive this draft and discard its unsaved in-memory changes?" : "Archive this draft? The current edit lease will be revoked.")) return; const r = await fetch(endpoint, { method: "DELETE" }); const d = await r.json(); if (!r.ok) setMessage(d.error ?? "Archive failed."); else loseLease("Draft archived and editing stopped."); }
  async function releaseLease() { if (!lease) return; if ((dirtyRef.current || sectionUnsavedRef.current) && !confirm("Release the lease and discard unsaved changes? Copy them first if you need them.")) return; const r = await fetch(`${endpoint}/lease`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence }) }).catch(() => null); if (!r?.ok) { setLeaseAccess("uncertain"); setMessage("Lease release could not be confirmed. Verify access before continuing."); return; } loseLease("Edit lease released."); }
  async function refreshFiles() { const r = await fetch(`${endpoint}/files`, { cache: "no-store" }); const d = await r.json().catch(() => ({})); if (r.ok) setFiles(d.files); }
  async function uploadFile(file?: File) { if (!file || !lease) return; if (files.length >= 5) { setFileMessage("Remove a file before adding another; drafts allow five supporting files."); return; } setFileMessage("Uploading privately and extracting bounded text…"); const body = new FormData(); body.set("file", file); body.set("versionId", props.versionId); body.set("instanceId", lease.instanceId); body.set("token", lease.token); body.set("fence", String(lease.fence)); body.set("ownerEpoch", String(lease.ownerEpoch)); const r = await fetch(`${endpoint}/files`, { method: "POST", body }).catch(() => null); const d = await r?.json().catch(() => ({})); if (!r?.ok) { setFileMessage(d?.error ?? "Upload failed. Any reserved record remains visible for cleanup."); await refreshFiles(); return; } setFiles((current) => [...current, { id: d.fileId, original_name: d.name, state: "ready", extraction_error: null, byte_size: file.size }]); setFileMessage("File stored privately and text extraction completed."); }
  async function removeFile(fileId: string) { if (!lease || !confirm("Remove this supporting file from the draft?")) return; const r = await fetch(`${endpoint}/files/${fileId}`, { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, instanceId: lease.instanceId, token: lease.token, fence: lease.fence, ownerEpoch: lease.ownerEpoch }) }); const d = await r.json(); if (!r.ok) setFileMessage(d.error ?? "File removal failed; its record was retained."); else { setFiles((current) => current.filter((file) => file.id !== fileId)); setFileMessage("File and metadata removed."); } }
  function changePriceKind(kind: string) { markEdited(); const base = { currency: String(commercial.currency ?? "USD") }; if (kind === "fixed") setCommercial({ ...base, kind, items: [{ description: "Verified proposal fee", quantity: 1, unit_price_minor: "0" }], discount_minor: "0", tax_bps: 0 }); else if (kind === "range") setCommercial({ ...base, kind, minimum_minor: "0", maximum_minor: "0" }); else setCommercial({ ...base, kind: "tbd", items: [] }); }
  function updateFixedItem(update: Partial<{ description: string; quantity: number; unit_price_minor: string }>) { const existing = Array.isArray(commercial.items) ? (commercial.items as { description: string; quantity: number; unit_price_minor: string }[])[0] : undefined; const item = { description: existing?.description ?? "Verified proposal fee", quantity: existing?.quantity ?? 1, unit_price_minor: existing?.unit_price_minor ?? "0", ...update }; markEdited(); setCommercial({ ...commercial, kind: "fixed", items: [item] }); }
  async function copyRecovery() {
    if (!dirtyRef.current) { setMessage("There are no unsaved changes to copy."); return; }
    const payload = JSON.stringify({ intake, commercial: inputCommercial(commercial) }, null, 2); setRecoveryText(payload);
    try { await navigator.clipboard.writeText(payload); setMessage("Unsaved draft copied. It remains unsaved; compare before reapplying after loading another revision."); }
    catch { setMessage("Clipboard access was blocked. Select and copy the recovery text shown below; it remains unsaved."); }
  }
  const saveLabel = sectionUnsaved ? "Proposal section edits are unsaved" : !networkOnline ? (hasUnsaved ? "Offline · unsaved changes" : "Offline") : leaseAccess === "uncertain" ? (hasUnsaved ? "Save status uncertain" : "Editing access needs verification") : saveState === "saving" ? "Saving changes…" : saveState === "dirty" ? "Unsaved changes" : saveState === "conflict" ? "Newer revision · manual recovery needed" : saveState === "invalid" ? "Unsaved changes need correction" : savedAt ? `Saved at ${new Date(savedAt).toLocaleTimeString()}` : "No unsaved changes";
  const fieldsDisabled = readOnly || !networkOnline || leaseAccess !== "active" || saveState === "uncertain" || saveState === "conflict";
  const canSubmit = props.status === "draft" && props.ownerId === props.currentUserId && !readOnly && Boolean(lease) && leaseAccess === "active" && networkOnline && !hasUnsaved && !sectionUnsaved && saveState === "clean";
  return <div className="draft-layout"><section className="draft-editor">
    <div className="lease-bar"><div><strong>{readOnly && hasUnsaved ? saveLabel : readOnly ? "Read-only draft" : saveLabel}</strong><small>Revision {revision} · one assigned owner · database-checked lease</small></div>{props.ownerId === props.currentUserId && props.status === "draft" && <div className="inline-actions">{!lease ? <><button type="button" className="primary-button" disabled={!networkOnline || revalidating} onClick={() => void acquire(false)}>{hasUnsaved ? "Resume editing & verify" : "Start editing"}</button>{needsTakeover && <button type="button" className="quiet-button" onClick={() => { if (confirm("Take over this owner's other tab? Any unsaved changes in that tab may be lost.")) void acquire(true); }}>Take over tab</button>}</> : leaseAccess === "active" ? <button type="button" className="quiet-button" onClick={() => void releaseLease()}>Release lease</button> : <button type="button" className="primary-button" disabled={!networkOnline || revalidating} onClick={() => void retrySave()}>{revalidating ? "Checking lease…" : hasUnsaved ? "Verify lease & retry save" : "Verify editing access"}</button>}</div>}</div>
    <p className="editor-message" role="status">{message}</p>
    {hasUnsaved && saveState !== "clean" && <div className="recovery-callout"><strong>{saveState === "conflict" ? "A newer revision needs your review." : saveState === "uncertain" ? "Unsaved changes are held in this tab." : saveState === "invalid" ? "These changes are not saved yet." : "Unsaved changes."}</strong><p>{leaseAccess === "active" ? "No newer revision will be overwritten automatically. Copy your draft or load the latest committed version." : "Writes are paused until authorization, the latest revision and an edit lease are verified. The unsaved text has not been reported as saved."}</p><button type="button" className="quiet-button" onClick={() => void copyRecovery()}>Copy unsaved draft data</button>{networkOnline && <button type="button" className="quiet-button" onClick={() => void loadLatest()}>Compare / load latest saved draft</button>}{recoveryText && <label>Recovery copy<textarea readOnly rows={8} value={recoveryText} onFocus={(event) => event.currentTarget.select()} /></label>}</div>}
    {props.status === "draft" && props.ownerId === props.currentUserId && <SubmissionPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} revision={revision} ownerEpoch={props.ownerEpoch} lease={lease} canSubmit={canSubmit} pendingChanges={hasUnsaved || sectionUnsaved} />}
    <GenerationPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} initialDocument={props.initialDocument} revision={revision} lease={lease} leaseActive={leaseAccess === "active" && networkOnline} disabled={fieldsDisabled || hasUnsaved} onRevision={(next) => { setRevision(next); persistedDraftRef.current = { ...persistedDraftRef.current, revision: next }; if (leaseRef.current) leaseRef.current.revision = next; }} onUnsavedChange={markSectionUnsaved} /><fieldset disabled={fieldsDisabled} className="draft-fields"><legend>Proposal intake</legend>{intakeFields.map(([key, label, type]) => <label key={key}>{label}{type === "area" ? <textarea rows={4} maxLength={key === "client_needs_summary" || key === "project_scope" ? 16000 : 12000} value={intake[key] ?? ""} onChange={(e) => updateIntake(key, e.target.value)} /> : <input type={type} maxLength={key === "client_email" ? 320 : 160} value={intake[key] ?? ""} onChange={(e) => updateIntake(key, e.target.value)} />}</label>)}</fieldset>
    <fieldset disabled={fieldsDisabled} className="draft-fields"><legend>Commercial record</legend><label>Price type<select value={String(commercial.kind ?? "tbd")} onChange={(e) => changePriceKind(e.target.value)}><option value="tbd">To be determined</option><option value="fixed">Fixed amount</option><option value="range">Range</option></select></label><label>Currency<select value={String(commercial.currency ?? "USD")} onChange={(e) => { markEdited(); setCommercial({ ...commercial, currency: e.target.value }); }}><option>USD</option><option>NGN</option><option>GBP</option><option>EUR</option></select></label>{commercial.kind === "fixed" && <><label>Line item<input maxLength={160} value={String((commercial.items as { description?: string }[] | undefined)?.[0]?.description ?? "")} onChange={(e) => updateFixedItem({ description: e.target.value })} /></label><label>Quantity<input type="number" min={1} max={100000} step={1} value={Number((commercial.items as { quantity?: number }[] | undefined)?.[0]?.quantity ?? 1)} onChange={(e) => { const quantity = Number(e.target.value); if (Number.isInteger(quantity) && quantity >= 1 && quantity <= 100000) updateFixedItem({ quantity }); }} /></label><label>Unit price (minor units)<input inputMode="numeric" value={String((commercial.items as { unit_price_minor?: string }[] | undefined)?.[0]?.unit_price_minor ?? "0")} onChange={(e) => { const value = e.target.value; if (/^\d{0,14}$/.test(value)) updateFixedItem({ unit_price_minor: value || "0" }); }} /><small>Integer minor units only. Totals are calculated on the server using exact integer arithmetic.</small></label><p className="form-hint">Discount: 0 · Tax: 0 basis points · Totals are canonicalized on save.</p></>}{commercial.kind === "range" && <div className="form-grid"><label>Minimum (minor units)<input inputMode="numeric" value={String(commercial.minimum_minor ?? "0")} onChange={(e) => { if (/^\d{0,14}$/.test(e.target.value)) { markEdited(); setCommercial({ ...commercial, minimum_minor: e.target.value || "0" }); } }} /></label><label>Maximum (minor units)<input inputMode="numeric" value={String(commercial.maximum_minor ?? "0")} onChange={(e) => { if (/^\d{0,14}$/.test(e.target.value)) { markEdited(); setCommercial({ ...commercial, maximum_minor: e.target.value || "0" }); } }} /></label></div>}<p className="form-hint">Commercial values are stored separately from narrative notes. No pricing is inferred.</p></fieldset>
    </section><aside className="draft-sidebar"><section className="team-section"><h2>Supporting documents</h2><p>Private workspace storage; PDF, DOCX, TXT and Markdown up to 10 MB per file. Maximum five.</p>{!fieldsDisabled && lease && <label className="upload-button">Upload file<input type="file" accept=".pdf,.docx,.txt,.md,.markdown" onChange={(e) => { void uploadFile(e.target.files?.[0]); e.currentTarget.value = ""; }} /></label>}{files.length ? files.map((file) => <div className="file-row" key={file.id}><span>{file.original_name}</span><small>{file.state} · {(file.byte_size / 1024).toFixed(0)} KB</small><div className="inline-actions"><a href={`/api/organizations/${props.orgId}/proposals/${props.proposalId}/files/${file.id}`}>Download privately</a>{!fieldsDisabled && lease && <button type="button" className="quiet-button" onClick={() => void removeFile(file.id)}>Remove</button>}</div></div>) : <p className="empty-state">No supporting files.</p>}<p className="form-hint" role="status">{fileMessage}</p></section>{props.status === "draft" && props.ownerId === props.currentUserId && <DeliveryPreferencesPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} contactEmail={props.contactEmail} lease={lease} leaseActive={leaseAccess === "active" && networkOnline} canSave={!hasUnsaved && !sectionUnsaved && saveState === "clean"} revision={revision} onRevision={(next) => { setRevision(next); persistedDraftRef.current = { ...persistedDraftRef.current, revision: next }; if (leaseRef.current) leaseRef.current.revision = next; setLease((current) => current ? { ...current, revision: next } : current); }} />}{props.canReassign && <section className="team-section"><h2>Reassign owner</h2><form className="phase2-form" onSubmit={reassign}><label>Active teammate<select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>{props.members.map((m) => <option value={m.user_id} key={m.user_id}>{m.full_name || m.email} · {m.role}</option>)}</select></label><label>Reason<textarea required minLength={8} maxLength={500} value={reassignReason} onChange={(e) => setReassignReason(e.target.value)} /></label><button className="quiet-button">Reassign and revoke old lease</button></form></section>}{props.status === "draft" && <section className="team-section"><h2>Archive</h2><p>Archive closes this draft and revokes active editing.</p><button className="quiet-button" onClick={() => void archive()}>Archive proposal</button></section>}</aside></div>;
}
