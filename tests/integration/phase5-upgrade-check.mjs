import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const container = process.env.LOCAL_SUPABASE_DB_CONTAINER;
const projectId = process.env.LOCAL_SUPABASE_PROJECT_ID;
const snapshotPath = process.env.PHASE5_UPGRADE_SNAPSHOT_PATH;
assert.equal(projectId, "proposal-platform-phase5-replay-20261231", "upgrade check is restricted to the dedicated Phase 5 project");
assert.equal(container, "supabase_db_proposal-platform-phase5-replay-20261231", "upgrade check uses the exact disposable database container");
assert.ok(snapshotPath, "snapshot path is required");

const existingTables = [
  "approval_decisions", "audit_events", "clients", "draft_edit_leases", "generation_candidates",
  "generation_dispatch_outbox", "generation_operations", "generation_usage_ledger", "invitations",
  "memberships", "organization_ai_budgets", "organization_settings", "organizations", "profiles",
  "project_ai_budget", "proposal_contributors", "proposal_pdf_artifacts", "proposal_pdf_export_details",
  "proposal_review_assignments", "proposal_revision_requests", "proposal_versions", "proposals", "supporting_files",
];

const tableQueries = existingTables.map((table) => {
  const rows = "coalesce(string_agg(to_jsonb(t)::text, chr(10) order by to_jsonb(t)::text), '')";
  return `select 'table|${table}|' || count(*)::text || '|' || encode(extensions.digest(convert_to(${rows},'UTF8'),'sha256'),'hex') from public.${table} t`;
});
const frozenQuery = `select line from (
  select 'frozen|' || id::text || '|' || encode(snapshot_hash,'hex') as line
  from public.proposal_versions where snapshot_hash is not null
) x`;
const artifactQuery = `select line from (
  select 'artifact|' || id::text || '|' || encode(pdf_sha256,'hex') || '|' || byte_size::text || '|' || state || '|' || encode(approved_content_hash,'hex') as line
  from public.proposal_pdf_artifacts
) x`;
const query = [...tableQueries, frozenQuery, artifactQuery].join(" union all ") + " order by 1;";

function readCurrentSnapshot() {
  let stdout;
  try {
    stdout = execFileSync("docker.exe", ["exec", container, "psql", "-U", "postgres", "-d", "postgres", "-At", "-c", query], {
      encoding: "utf8", windowsHide: true, maxBuffer: 2 * 1024 * 1024,
    });
  } catch {
    throw new Error("Could not read the verified disposable Phase 4 data fingerprint.");
  }
  return stdout.split(/\r?\n/).filter(Boolean).sort();
}

const actual = readCurrentSnapshot();
const frozenCount = actual.filter((line) => line.startsWith("frozen|")).length;
const readyArtifactCount = actual.filter((line) => line.startsWith("artifact|") && line.split("|")[4] === "ready").length;

if (process.argv[2] === "snapshot") {
  assert.ok(frozenCount > 0, "populated Phase 4 upgrade must contain immutable frozen snapshots");
  assert.ok(readyArtifactCount > 0, "populated Phase 4 upgrade must contain verified ready PDF artifacts");
  const tableCount = actual.filter((line) => line.startsWith("table|")).length;
  assert.equal(tableCount, existingTables.length, "all existing Phase 1–4 public table hashes are captured");
  writeFileSync(snapshotPath, JSON.stringify({ projectId, lines: actual }, null, 2) + "\n", { flag: "w", mode: 0o600 });
  console.log(`Captured exact Phase 1–4 row fingerprints for ${tableCount} tables, ${frozenCount} frozen snapshots and ${readyArtifactCount} ready PDF artifacts; only hashes and synthetic IDs were written to the ignored snapshot file.`);
} else if (process.argv[2] === "verify") {
  const previous = JSON.parse(readFileSync(snapshotPath, "utf8"));
  assert.equal(previous.projectId, projectId, "snapshot belongs to the verified disposable project");
  assert.deepEqual(actual, previous.lines, "Phase 5 additive upgrade must preserve every Phase 1–4 row fingerprint, frozen snapshot hash and PDF artifact hash/size/state");
  console.log(`Populated Phase 4→5 upgrade preserved all ${existingTables.length} prior-table fingerprints, ${frozenCount} immutable snapshot hashes and ${readyArtifactCount} ready PDF artifact records.`);
} else {
  throw new Error("Expected snapshot or verify command.");
}
