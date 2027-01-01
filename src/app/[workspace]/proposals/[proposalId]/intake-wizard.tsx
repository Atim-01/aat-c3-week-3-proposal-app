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

type FileRow = { id: string; original_name: string; state: string; extraction_error: string | null; byte_size: number };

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
  canGenerate: boolean;
  onIntake: (key: string, value: string) => void;
  onCommercial: (value: Record<string, unknown>) => void;
  onSaveContinue: () => void | Promise<void>;
  onContinueWithoutDocuments: () => void | Promise<void>;
  onUpload: (file?: File) => void;
  onRemoveFile: (fileId: string) => void;
  onGenerate: () => void;
  onOpenEditor: () => void;
  onImport: (intake: Record<string, string>, commercial: Record<string, unknown> | null) => void;
}) {
  const completed = completedIntakeSteps({
    intake: props.intake,
    commercial: props.commercial,
    savedIntake: props.savedIntake,
    savedCommercial: props.savedCommercial,
    files: props.files,
    supportingStepAcknowledged: props.supportingStepAcknowledged,
  });
  const currency = String(props.commercial.currency ?? "USD");
  const required = new Set(STEP_REQUIRED_FIELDS[props.step] ?? []);
  const field = (key: IntakeFieldKey, type: "text" | "email" | "date" | "area" = "text") => {
    const error = fieldError(props.issues, key);
    const errorId = `${key}-error`;
    return (
      <label>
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
        <label className="full"><span>Salesperson name</span><input value={props.intake.salesperson_name} readOnly /></label>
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
        <label>
          <span>Currency</span>
          <select disabled={props.disabled} value={SUPPORTED_CURRENCIES.includes(currency as typeof SUPPORTED_CURRENCIES[number]) ? currency : "USD"} onChange={(event) => props.onCommercial({ ...props.commercial, currency: event.target.value, kind: props.commercial.kind ?? "tbd", items: Array.isArray(props.commercial.items) ? props.commercial.items : [] })}>
            {SUPPORTED_CURRENCIES.map((item) => <option key={item}>{item}</option>)}
          </select>
        </label>
        {fieldError(props.issues, "currency") ? <span className="field-error" role="alert">{fieldError(props.issues, "currency")}</span> : null}
      </div>}
      {props.step === 4 && <div className="supporting-panel">
        <p className="form-hint">Supporting documents are optional. You can continue without uploading files.</p>
        <div className="upload-drop" onDragOver={(event) => { event.preventDefault(); }} onDrop={(event) => { event.preventDefault(); if (!props.disabled) props.onUpload(event.dataTransfer.files?.[0]); }}>
          <strong>Drop files here or choose files</strong>
          <p>PDF, DOCX, TXT, MD · 10 MB · 5 files</p>
          {!props.disabled && <label className="secondary-button choose-files-button">Choose files<input type="file" accept=".pdf,.docx,.txt,.md,.markdown" onChange={(event) => { props.onUpload(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>}
        </div>
        {props.files.length ? <div className="table-scroll"><table className="directory-table"><thead><tr><th>File</th><th>Status</th><th>Included</th><th className="is-right">Action</th></tr></thead><tbody>
          {props.files.map((file) => <tr key={file.id}><td><strong>{file.original_name}</strong><div className="table-sub">{(file.byte_size / 1024).toFixed(0)} KB</div></td><td>{file.state}{file.extraction_error ? ` · ${file.extraction_error}` : ""}</td><td>{file.state === "ready" ? "Included" : "Not included"}</td><td className="is-right directory-actions"><a href={`/api/organizations/${props.orgId}/proposals/${props.proposalId}/files/${file.id}`}>Download</a>{!props.disabled && <button type="button" className="text-action is-danger" onClick={() => props.onRemoveFile(file.id)}>Remove</button>}</td></tr>)}
        </tbody></table></div> : <p className="empty-state">No supporting files yet.</p>}
        {props.files.some((file) => file.state !== "ready") && <p className="status-banner is-warn">One or more documents need attention.</p>}
        {filesError ? <p className="field-error" role="alert">{filesError}</p> : null}
        <p className="form-hint" role="status">{props.fileMessage}</p>
      </div>}
      {props.step === 5 && <div className="generation-ready">
        {props.generationPhase === "success" ? <>
          <h2>Your proposal is ready for review!</h2>
          <p>Review the generated candidate in the editor. Nothing is accepted, approved or delivered until you choose those actions.</p>
          <button type="button" className="primary-button" onClick={props.onOpenEditor}>View proposal in editor</button>
        </> : props.generationPhase === "loading" ? <>
          <h2>Generating your proposal</h2>
          <div className="generation-progress" role="status" aria-live="polite">
            <span className="generation-spinner" aria-hidden="true" />
            <p>{props.generationMessage}</p>
          </div>
        </> : props.generationPhase === "failure" ? <>
          <h2>Generation could not be completed</h2>
          <p className="status-banner is-error" role="alert">{props.generationMessage}</p>
          {!props.canSave
            ? <button type="button" className="primary-button" onClick={props.onOpenEditor}>View proposal in editor</button>
            : <button type="button" className="primary-button" disabled={!props.canGenerate || props.generationBusy} onClick={props.onGenerate}>Generate proposal</button>}
        </> : <>
          <h2>{props.canGenerate || !props.canSave ? "Ready to generate your proposal" : "Complete the required intake before generating"}</h2>
          {!props.canGenerate && props.canSave && <p className="form-hint">Finish and save the required fields in the earlier steps. Supporting documents remain optional.</p>}
          {!props.canSave && <p className="form-hint">Start editing to generate this proposal. You can still open the editor to review existing content.</p>}
          {props.generationMessage ? <p className="form-hint" role="status">{props.generationMessage}</p> : null}
          {!props.canSave
            ? <button type="button" className="primary-button" onClick={props.onOpenEditor}>View proposal in editor</button>
            : <button type="button" className="primary-button" disabled={!props.canGenerate || props.generationBusy} onClick={props.onGenerate}>Generate proposal</button>}
        </>}
      </div>}
      <div className="wizard-actions">
        <button type="button" className="quiet-button" disabled={props.step === 1} onClick={() => props.onStep(Math.max(1, props.step - 1))}>← Back</button>
        {props.step < 5
          ? continueWithoutDocuments
            ? <button type="button" className="primary-button" onClick={() => void props.onContinueWithoutDocuments()}>{props.canSave ? "Continue without documents →" : "Continue without documents →"}</button>
            : <button type="button" className="primary-button" onClick={() => void props.onSaveContinue()}>{props.canSave ? "Save & continue →" : "Continue →"}</button>
          : props.generationPhase === "success"
            ? <button type="button" className="primary-button" onClick={props.onOpenEditor}>View proposal in editor</button>
            : props.generationPhase === "loading"
              ? <button type="button" className="primary-button" disabled>Generating…</button>
              : !props.canSave
              ? <button type="button" className="primary-button" onClick={props.onOpenEditor}>View editor →</button>
              : <button type="button" className="primary-button" disabled={!props.canGenerate || props.generationBusy} onClick={props.onGenerate}>Generate proposal</button>}
      </div>
    </section>
  );
}

