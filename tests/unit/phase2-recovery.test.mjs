import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

async function loadTypeScript(path) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const output = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(output).toString("base64")}`);
}

const recovery = await loadTypeScript("../../src/lib/proposals/recovery.ts");
const origins = await loadTypeScript("../../src/lib/app-origin.ts");
const base = { authenticated: true, activeMembership: true, assignedOwner: true, editableDraft: true, leaseValid: true, hasUnsaved: true, expectedRevision: 4, latestRevision: 4, localMatchesLatest: false };

test("connection loss during pending autosave retains draft and pauses protected writes", () => {
  assert.equal(recovery.decideDraftRecovery({ ...base, leaseValid: false }), "retain-lease-ended");
});
test("reconnection with valid lease and unchanged revision can retry safely", () => {
  assert.equal(recovery.decideDraftRecovery(base), "retry-save");
});
test("reconnection after lease expiry retains text without allowing a save", () => {
  assert.equal(recovery.decideDraftRecovery({ ...base, leaseValid: false }), "retain-lease-ended");
});
test("another tab takeover retains text until lease verification and takeover", () => {
  assert.equal(recovery.decideDraftRecovery({ ...base, leaseValid: false }), "retain-lease-ended");
  assert.equal(recovery.decideDraftRecovery({ ...base, latestRevision: 5 }), "conflict");
});
test("revision conflict never retries over a newer committed revision", () => {
  assert.equal(recovery.decideDraftRecovery({ ...base, latestRevision: 5 }), "conflict");
});
test("membership revocation clears confidential draft content", () => {
  assert.equal(recovery.decideDraftRecovery({ ...base, activeMembership: false, leaseValid: false }), "clear-access-lost");
});
test("invitation URL uses configured local origin including address and port", () => {
  const request = new Request("http://localhost:3001/api/team", { headers: { host: "localhost:3001" } });
  assert.equal(origins.appUrl("/accept-invitation?token=abc", request, "http://127.0.0.1:3001"), "http://127.0.0.1:3001/accept-invitation?token=abc");
});
test("invitation URL uses configured production origin and port", () => {
  const request = new Request("http://localhost:3001/api/team");
  assert.equal(origins.appUrl("/accept-invitation?token=abc", request, "https://proposals.example.test:8443"), "https://proposals.example.test:8443/accept-invitation?token=abc");
});
test("invitation URL builder refuses an unsafe cross-origin path", () => {
  const request = new Request("http://localhost:3001/api/team");
  assert.equal(origins.appUrl("https://attacker.example/accept", request, "http://127.0.0.1:3001"), null);
});
