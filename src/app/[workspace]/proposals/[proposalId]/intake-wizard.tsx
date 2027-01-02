"use client";

import { INTAKE_FIELD_LABELS, SUPPORTED_CURRENCIES, type IntakeFieldKey, type IntakeRecord } from "@/lib/intake/fields";
import {
  INTAKE_STEP_LABELS,
  STEP_REQUIRED_FIELDS,
  canOpenIntakeStep,
  completedIntakeSteps,
  type IntakeStepIssue,
} from "@/lib/intake/steps";
import type { IntakeGenerationPhase } from "@/lib/proposals/generation-progress";
import { formatFileSize, occupyingAttachmentCount, selectedGenerationCount, SUPPORTING_FILE_ACCEPT } from "@/lib/files/limits";
import { SparkleIcon } from "@/components/action-icons";
import { GenerationModal } from "./generation-modal";
import { UploadErrorModal, type UploadRejection } from "./upload-error-modal";
import { CommercialConfirm } from "./commercial-confirm";

type FileRow = { id: string; original_name: string; state: string; extraction_error: string | null; byte_size: number; include_in_generation?: boolean; downloadable?: boolean; retryable?: boolean };

function statusLabel(state: string) {
  if (state === "ready") return "Ready";
  if (state === "failed") return "Failed";
  return "Processing";
}

function fieldError(issues: IntakeStepIssue[], field: string) {
  return issues.find((issue) => issue.field === field)?.message ?? "";
}

export function IntakeWizard(props: {
  orgId: string;
  proposalId: string;
  step: number;
  onStep: (step: number) => void;
  intake: IntakeRecord;
  commercial: Record<string, unknown>;
  savedIntake: IntakeRecord;
  savedCommercial: Record<string, unknown>;
  supportingStepAcknowledged: boolean;
  disabled: boolean;
  canSave: boolean;
  files: FileRow[];
  fileMessage: string;
  issues: IntakeStepIssue[];
  generationPhase: IntakeGenerationPhase;
  generationMessage: string;
  generationBusy: boolean;
  generationStageIndex: number;
  generationUnknown: boolean;
  canRetryGeneration: boolean;
  canGenerate: boolean;
  generationModalOpen: boolean;
  uploadRejections: UploadRejection[];
  onCloseUploadErrors: () => void;
  onIntake: (key: string, value: string) => void;
  onCommercial: (value: Record<string, unknown>) => void;
  onSaveContinue: () => void | Promise<void>;
  onContinueWithoutDocuments: () => void | Promise<void>;
  onUpload: (files: File[]) => void;
  onRemoveFile: (fileId: string) => void;
  onToggleInclude: (fileId: string, include: boolean) => void;
  onRetryFile: (fileId: string) => void;
  onGenerate: () => void;
  onOpenEditor: () => void;
  onCheckGeneration: () => void;
  onCloseGeneration: () => void;
  onImport: (intake: Record<string, string>, commercial: Record<string, unknown> | null) => void;
}) {
  const completed = completedIntakeSteps({
    intake: props.intake,
    commercial: props.commercial,
    savedIntake: props.savedIntake,
    savedCommercial: props.savedCommercial,
    supportingStepAcknowledged: props.supportingStepAcknowledged,
  });
  const currency = String(props.commercial.currency ?? "USD");
  const required = new Set(STEP_REQUIRED_FIELDS[props.step] ?? []);
  const field = (key: IntakeFieldKey, type: "text" | "email" | "date" | "area" = "text") => {
    const error = fieldError(props.issues, key);
    const errorId = `${key}-error`;
    return (
      <label data-field={key}>
        <span>{INTAKE_FIELD_LABELS[key]}{required.has(key) ? <> <span className="required-mark">*</span></> : null}</span>
        {type === "area"
          ? <textarea rows={4} disabled={props.disabled} value={props.intake[key] ?? ""} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} onChange={(event) => props.onIntake(key, event.target.value)} />
          : <input type={type} disabled={props.disabled} value={props.intake[key] ?? ""} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} onChange={(event) => props.onIntake(key, event.target.value)} />}
        {error ? <span className="field-error" id={errorId} role="alert">{error}</span> : null}
      </label>
    );
  };
  const filesError = fieldError(props.issues, "files") || fieldError(props.issues, "currency") || fieldError(props.issues, "commercial");
  const continueWithoutDocuments = props.step === 4 && props.files.length === 0;

  return (
    <section className="intake-wizard">
      <div className="intake-steps" role="tablist" aria-label="Intake progress">
        {INTAKE_STEP_LABELS.map((label, index) => {
          const step = index + 1;
          const complete = step < 5 && completed[index];
          const reachable = canOpenIntakeStep(step, props.step, completed);
          return (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={props.step === step}
              aria-disabled={!reachable}
              disabled={!reachable}
              className={`${props.step === step ? "is-active" : ""}${complete && props.step !== step ? " is-complete" : ""}`}
              onClick={() => { if (reachable) props.onStep(step); }}
            >
              {complete && props.step !== step ? <span className="step-tick" aria-hidden="true">✓ </span> : null}{label}
            </button>
          );
        })}
      </div>
      {props.step === 1 && <div className="dialog-form two-col">
        {field("company_name")}
        {field("client_name")}
        {field("client_email", "email")}
        {field("date_of_call", "date")}
        {field("salesperson_name")}
        <div className="full">{field("client_needs_summary", "area")}</div>
      </div>}
      {props.step === 2 && <div className="dialog-form">
        {field("project_scope", "area")}
        {field("goals_and_objectives", "area")}
        {field("recommended_services", "area")}
      </div>}
      {props.step === 3 && <div className="dialog-form">
        {field("proposed_timeline", "area")}
        {field("estimated_pricing", "area")}
        <label data-field="currency">
          <span>Currency</span>
          <select disabled={props.disabled} value={SUPPORTED_CURRENCIES.includes(currency as typeof SUPPORTED_CURRENCIES[number]) ? currency : "USD"} onChange={(event) => props.onCommercial({ ...props.commercial, currency: event.target.value, kind: props.commercial.kind ?? "tbd", items: Array.isArray(props.commercial.items) ? props.commercial.items : [] })}>
            {SUPPORTED_CURRENCIES.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        {fieldError(props.issues, "currency") ? <span className="field-error" role="alert">{fieldError(props.issues, "currency")}</span> : null}
        <CommercialConfirm orgId={props.orgId} proposalId={props.proposalId} commercial={props.commercial} disabled={props.disabled} filesKey={props.files.map((file) => `${file.id}:${file.state}:${file.include_in_generation !== false}`).join("|")} onCommercial={props.onCommercial} />
      </div>}
      {props.step === 4 && <div className="supporting-panel" data-field="documents">
        <div className="supporting-heading">
          <h2>Supporting material (optional)</h2>
          <p className="form-hint">{occupyingAttachmentCount(props.files)} of 5 files</p>
        </div>
        <p className="form-hint">Supporting documents are optional. You can continue without uploading files.</p>
        <div className={`upload-drop${props.disabled ? " is-disabled" : ""}`} onDragOver={(event) => { event.preventDefault(); }} onDrop={(event) => { event.preventDefault(); if (!props.disabled) props.onUpload(Array.from(event.dataTransfer.files ?? [])); }}>
          <strong>Drop files here or choose files</strong>
          <p>PDF, DOCX, TXT, MD · 10 MB · 5 files</p>
          <label className={`secondary-button choose-files-button${props.disabled ? " is-disabled" : ""}`}>Choose files<input type="file" multiple accept={SUPPORTING_FILE_ACCEPT} disabled={props.disabled} onChange={(event) => { props.onUpload(Array.from(event.target.files ?? [])); event.currentTarget.value = ""; }} /></label>
        </div>
        {props.files.length ? <div className="table-scroll"><table className="directory-table"><thead><tr><th>File</th><th>Status</th><th>Include</th><th className="is-right">Action</th></tr></thead><tbody>
          {props.files.map((file) => {
            const ready = file.state === "ready";
            const failed = file.state === "failed";
            const included = ready && file.include_in_generation !== false;
            return <tr key={file.id}>
              <td><strong>{file.original_name}</strong><div className="table-sub">{formatFileSize(file.byte_size)}</div></td>
              <td><span className={`status-badge ${ready ? "accepted" : failed ? "revoked" : "pending"}`}>{statusLabel(file.state)}</span>{failed && file.extraction_error ? <div className="table-sub">{file.extraction_error}</div> : null}</td>
              <td><label className="include-toggle"><input type="checkbox" checked={included} disabled={props.disabled || !ready} onChange={(event) => props.onToggleInclude(file.id, event.target.checked)} /><span>{ready ? "Include" : failed ? "Excluded" : "Pending"}</span></label></td>
              <td className="is-right directory-actions">
                {(file.downloadable ?? ready) ? <a href={`/api/organizations/${props.orgId}/proposals/${props.proposalId}/files/${file.id}`}>Download</a> : null}
                {failed && (file.retryable ?? true) && !props.disabled ? <button type="button" className="text-action" onClick={() => props.onRetryFile(file.id)}>Retry</button> : null}
                {!props.disabled && file.state !== "reserved" && file.state !== "removing" ? <button type="button" className="text-action is-danger" onClick={() => props.onRemoveFile(file.id)}>Remove</button> : null}
              </td>
            </tr>;
          })}
        </tbody></table></div> : <p className="empty-state">No supporting files yet.</p>}
        <p className="form-hint">{selectedGenerationCount(props.files)} document{selectedGenerationCount(props.files) === 1 ? "" : "s"} selected for proposal generation.</p>
        {props.files.some((file) => file.state === "failed") && <p className="status-banner is-warn">Failed documents are excluded from generation. Remove or retry them if needed. You can still continue.</p>}
        {filesError ? <p className="field-error" role="alert">{filesError}</p> : null}
        {props.fileMessage ? <p className="form-hint" role="status">{props.fileMessage}</p> : null}
      </div>}
      {props.step === 5 && <div className="generation-ready">
        <button type="button" className="primary-button generate-proposal-button" disabled={props.generationBusy || props.disabled} onClick={props.onGenerate}><SparkleIcon />Generate proposal</button>
      </div>}
      {props.step < 5 ? <div className="wizard-actions">
        <button type="button" className="quiet-button" disabled={props.step === 1} onClick={() => props.onStep(Math.max(1, props.step - 1))}>← Back</button>
        {continueWithoutDocuments
          ? <button type="button" className="primary-button" onClick={() => void props.onContinueWithoutDocuments()}>Continue without documents →</button>
          : <button type="button" className="primary-button" onClick={() => void props.onSaveContinue()}>{props.canSave ? "Save & continue →" : "Continue →"}</button>}
      </div> : null}
      <UploadErrorModal open={props.uploadRejections.length > 0} rejections={props.uploadRejections} onClose={props.onCloseUploadErrors} />
      <GenerationModal
        open={props.generationModalOpen}
        phase={props.generationPhase === "success" || props.generationPhase === "failure" ? props.generationPhase : "loading"}
        stageIndex={props.generationStageIndex}
        error={props.generationMessage}
        canRetry={props.canRetryGeneration}
        unknownOutcome={props.generationUnknown}
        onRetry={props.onGenerate}
        onCheckStatus={props.onCheckGeneration}
        onViewEditor={props.onOpenEditor}
        onClose={props.onCloseGeneration}
      />
    </section>
  );
}

