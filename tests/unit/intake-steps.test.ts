import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { emptyIntake } from "../../src/lib/intake/fields";
import { defaultCommercial } from "../../src/lib/intake/validate";
import {
  canOpenIntakeStep,
  completedIntakeSteps,
  firstInvalidIntakeStep,
  intakeStepIsSavedAndValid,
  validateIntakeStep,
} from "../../src/lib/intake/steps";
import {
  GENERATION_STAGES,
  canRetryGeneration,
  generationFailureMessage,
  generationProgressMessage,
  generationQueueErrorMessage,
  generationStageIndex,
  intakeGenerationPhase,
  isGenerationBusy,
  shouldRecoverIntakeGeneration,
} from "../../src/lib/proposals/generation-progress";

const completeIntake = {
  ...emptyIntake(),
  company_name: "Northwind",
  client_needs_summary: "Reduce manual intake.",
  project_scope: "Document the current workflow.",
  goals_and_objectives: "Cut handling time.",
  recommended_services: "Workflow assessment.",
  proposed_timeline: "4 weeks",
  estimated_pricing: "USD 4,250",
};

test("each intake step requires only its own required fields and keeps optional contact details optional", () => {
  const intake = emptyIntake();
  assert.deepEqual(validateIntakeStep(1, intake, defaultCommercial()).map((issue) => issue.field).sort(), ["client_needs_summary", "company_name"]);
  assert.equal(validateIntakeStep(1, { ...intake, company_name: "Acme", client_needs_summary: "Need a portal." }, defaultCommercial()).length, 0);
  assert.ok(validateIntakeStep(1, { ...completeIntake, client_email: "not-an-email" }, defaultCommercial()).some((issue) => issue.field === "client_email"));
  assert.deepEqual(validateIntakeStep(2, completeIntake, defaultCommercial()).length, 0);
  assert.ok(validateIntakeStep(2, { ...completeIntake, project_scope: "" }, defaultCommercial()).some((issue) => issue.field === "project_scope"));
  assert.ok(validateIntakeStep(3, { ...completeIntake, proposed_timeline: "", estimated_pricing: "" }, defaultCommercial()).some((issue) => issue.field === "proposed_timeline"));
  assert.ok(validateIntakeStep(3, { ...completeIntake, estimated_pricing: "" }, defaultCommercial()).some((issue) => issue.field === "estimated_pricing"));
  assert.equal(validateIntakeStep(3, completeIntake, defaultCommercial()).length, 0);
  assert.equal(validateIntakeStep(4, completeIntake, defaultCommercial(), []).length, 0);
  assert.equal(validateIntakeStep(4, completeIntake, defaultCommercial(), [{ id: "file-1", state: "failed" }]).length, 0);
  assert.ok(validateIntakeStep(4, completeIntake, defaultCommercial(), [{ id: "file-1", state: "reserved" }]).some((issue) => issue.field === "files"));
  assert.equal(firstInvalidIntakeStep(completeIntake, defaultCommercial(), []), null);
});

test("navigation cannot skip incomplete steps and can return to earlier steps", () => {
  const incomplete = completedIntakeSteps({
    intake: emptyIntake(),
    commercial: defaultCommercial(),
    savedIntake: emptyIntake(),
    savedCommercial: defaultCommercial(),
    files: [],
    supportingStepAcknowledged: false,
  });
  assert.deepEqual(incomplete, [false, false, false, false]);
  assert.equal(canOpenIntakeStep(2, 1, incomplete), false);
  assert.equal(canOpenIntakeStep(5, 1, incomplete), false);
  assert.equal(canOpenIntakeStep(1, 3, incomplete), true);

  const awaitingDocuments = completedIntakeSteps({
    intake: completeIntake,
    commercial: defaultCommercial(),
    savedIntake: completeIntake,
    savedCommercial: defaultCommercial(),
    files: [],
    supportingStepAcknowledged: false,
  });
  assert.deepEqual(awaitingDocuments, [true, true, true, false]);
  assert.equal(canOpenIntakeStep(5, 4, awaitingDocuments), false);
  assert.equal(canOpenIntakeStep(4, 3, awaitingDocuments), true);

  const complete = completedIntakeSteps({
    intake: completeIntake,
    commercial: defaultCommercial(),
    savedIntake: completeIntake,
    savedCommercial: defaultCommercial(),
    files: [],
    supportingStepAcknowledged: true,
  });
  assert.deepEqual(complete, [true, true, true, true]);
  assert.equal(canOpenIntakeStep(5, 4, complete), true);
  assert.equal(canOpenIntakeStep(2, 4, complete), true);
});

test("completion ticks require saved validated values and drop when earlier information becomes invalid", () => {
  const unsaved = { ...completeIntake, company_name: "Northwind Traders" };
  assert.equal(intakeStepIsSavedAndValid({
    step: 1,
    intake: unsaved,
    commercial: defaultCommercial(),
    savedIntake: completeIntake,
    savedCommercial: defaultCommercial(),
    files: [],
    supportingStepAcknowledged: true,
  }), false);

  const brokenEarlier = { ...completeIntake, company_name: "" };
  const completed = completedIntakeSteps({
    intake: brokenEarlier,
    commercial: defaultCommercial(),
    savedIntake: brokenEarlier,
    savedCommercial: defaultCommercial(),
    files: [],
    supportingStepAcknowledged: true,
  });
  assert.deepEqual(completed, [false, false, false, false]);
  assert.equal(canOpenIntakeStep(4, 1, completed), false);
});

test("generation progress uses real operation states without fabricated percentages", () => {
  assert.equal(generationProgressMessage("queued"), "Preparing your client requirements");
  assert.equal(generationProgressMessage("running"), "Generating your proposal");
  assert.equal(generationProgressMessage("unknown"), "Confirming the generation result");
  assert.equal(isGenerationBusy("queued"), true);
  assert.equal(isGenerationBusy("unknown"), false);
  assert.equal(isGenerationBusy("succeeded"), false);
  assert.equal(intakeGenerationPhase([{ id: "op-1", kind: "generate_full", status: "running", last_error_code: null }], []), "loading");
  assert.equal(intakeGenerationPhase([{ id: "op-1", kind: "generate_full", status: "succeeded", last_error_code: null }], [{ id: "cand-1", kind: "generate_full", state: "pending" }]), "success");
  assert.equal(intakeGenerationPhase([{ id: "op-1", kind: "generate_full", status: "succeeded", last_error_code: null, candidate_id: "cand-1" }], []), "loading");
  assert.equal(intakeGenerationPhase([{ id: "op-1", kind: "generate_full", status: "failed", last_error_code: "provider_rejected" }], []), "failure");
  assert.equal(intakeGenerationPhase([{ id: "op-1", kind: "generate_full", status: "unknown", last_error_code: "provider_outcome_unknown_after_worker_claim_expired" }], []), "failure");
  assert.equal(shouldRecoverIntakeGeneration([{ id: "op-1", kind: "generate_full", status: "queued", last_error_code: null }], []), true);
  assert.doesNotMatch(generationProgressMessage("running"), /%|percent/i);
  assert.deepEqual([...GENERATION_STAGES], [
    "Validating proposal information",
    "Preparing supporting documents",
    "Generating proposal sections",
    "Validating generated proposal",
  ]);
  assert.equal(generationStageIndex({ starting: true, hasPendingCandidate: false }), 0);
  assert.equal(generationStageIndex({ starting: true, status: "succeeded", hasPendingCandidate: false }), 0);
  assert.equal(generationStageIndex({ starting: false, status: "queued", hasPendingCandidate: false }), 1);
  assert.equal(generationStageIndex({ starting: false, status: "running", providerStartedAt: null, hasPendingCandidate: false }), 1);
  assert.equal(generationStageIndex({ starting: false, status: "running", providerStartedAt: "2027-01-01T00:00:00.000Z", hasPendingCandidate: false }), 2);
  assert.equal(generationStageIndex({ starting: false, status: "succeeded", candidateId: "cand-1", hasPendingCandidate: false }), 3);
  assert.equal(generationStageIndex({ starting: false, status: "succeeded", hasPendingCandidate: true }), 4);
  assert.equal(canRetryGeneration({ id: "op-1", kind: "generate_full", status: "unknown", last_error_code: null }, ""), false);
  assert.equal(canRetryGeneration({ id: "op-1", kind: "generate_full", status: "failed", last_error_code: "provider_rejected" }, ""), true);
});

test("generation failures name the actual cause and keep the saved intake unchanged", () => {
  assert.match(generationFailureMessage({ id: "op-1", kind: "generate_full", status: "failed", last_error_code: "input_limit_exceeded" }), /too large for the configured generation input limit/);
  assert.match(generationFailureMessage({ id: "op-1", kind: "generate_full", status: "failed", last_error_code: "budget_exhausted" }), /budget is unavailable or exhausted/);
  assert.match(generationFailureMessage({ id: "op-1", kind: "generate_full", status: "failed", last_error_code: "provider_schema_invalid" }), /did not match the required structure/);
  assert.match(generationFailureMessage({ id: "op-1", kind: "generate_full", status: "failed", last_error_code: "provider_rejected_400" }), /rejected this generation request/);
  assert.match(generationFailureMessage({ id: "op-1", kind: "generate_full", status: "unknown", last_error_code: "provider_outcome_unknown" }), /could not be confirmed/);
  assert.match(generationFailureMessage({ id: "op-1", kind: "generate_full", status: "stale", last_error_code: "authorization_or_context_changed" }), /no longer current/);
  assert.doesNotMatch(generationFailureMessage({ id: "op-1", kind: "generate_full", status: "failed", last_error_code: "input_limit_exceeded" }), /^Generation failed\. Saved intake was not changed\.$/);
  assert.equal(generationQueueErrorMessage("P0001"), "The configured AI budget is unavailable or exhausted.");
  assert.equal(generationQueueErrorMessage("22001"), "This proposal is too large to generate. Shorten the intake or supporting documents, then try again.");
  assert.equal(generationQueueErrorMessage("22023", "add meaningful intake or supporting evidence before generation"), "Add meaningful intake or supporting evidence before generating.");
});

test("intake wizard markup requires step validation and a focused generate experience", () => {
  const wizard = readFileSync(new URL("../../src/app/[workspace]/proposals/[proposalId]/intake-wizard.tsx", import.meta.url), "utf8");
  const modal = readFileSync(new URL("../../src/app/[workspace]/proposals/[proposalId]/generation-modal.tsx", import.meta.url), "utf8");
  const editor = readFileSync(new URL("../../src/app/[workspace]/proposals/[proposalId]/editor.tsx", import.meta.url), "utf8");
  assert.match(wizard, /5\. Generate proposal|INTAKE_STEP_LABELS/);
  assert.match(wizard, /required-mark/);
  assert.match(wizard, /Continue without documents/);
  assert.match(wizard, /SparkleIcon/);
  assert.match(wizard, /Generate proposal/);
  assert.doesNotMatch(wizard, /Take over editing/);
  assert.doesNotMatch(editor, /Start editing/);
  assert.doesNotMatch(editor, /Take over editing/);
  assert.match(wizard, /props.step < 5 \? <div className="wizard-actions">/);
  assert.doesNotMatch(wizard, /Your proposal is ready for review!/);
  assert.doesNotMatch(wizard, /Ready to generate your proposal/);
  assert.doesNotMatch(wizard, /Review & generate/);
  assert.doesNotMatch(wizard, /readiness-grid/);
  assert.match(modal, /Your proposal is ready!/);
  assert.match(modal, /View proposal in editor/);
  assert.match(modal, /generation-modal-backdrop/);
  assert.match(modal, /GENERATION_STAGES/);
  assert.doesNotMatch(modal, /%|percent/i);
  assert.match(editor, /generateProposal/);
  assert.match(editor, /shouldRecoverIntakeGeneration/);
  assert.match(editor, /firstInvalidIntakeStep/);
  assert.match(editor, /acquireExclusive/);
  assert.match(editor, /restoreRetainedLease/);
  assert.match(editor, /generationRequestError \? "failure"/);
  assert.match(editor, /generationRequestKey/);
  assert.match(editor, /provider_started_at/);
});
