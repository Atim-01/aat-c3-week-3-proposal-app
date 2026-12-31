import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";

const url = process.env.LOCAL_SUPABASE_URL;
const key = process.env.LOCAL_SUPABASE_SECRET_KEY;
const markerPath = process.env.PHASE4_UPGRADE_COUNTS_PATH;
assert.ok(url && key && markerPath, "isolated local database and temporary count marker are required");
assert.equal(new URL(url).hostname, "127.0.0.1");
assert.equal(new URL(url).port, "57141");
const admin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
const tables = ["organizations", "memberships", "clients", "proposals", "proposal_versions", "supporting_files", "draft_edit_leases", "generation_operations", "generation_candidates", "generation_usage_ledger", "generation_dispatch_outbox"];
const counts = {};
for (const table of tables) {
  const { count, error } = await admin.from(table).select("*", { count: "exact", head: true });
  assert.ifError(error);
  counts[table] = count;
}
if (process.argv[2] === "snapshot") {
  await writeFile(markerPath, JSON.stringify(counts), { encoding: "utf8", flag: "w" });
  assert.ok((counts.proposals ?? 0) > 0 && (counts.generation_operations ?? 0) > 0, "Phase 3 upgrade fixture contains populated proposals and generation operations");
  console.log("Captured aggregate counts for populated disposable Phase 3 tables. No row content was written to the marker.");
} else if (process.argv[2] === "verify") {
  const expected = JSON.parse(await readFile(markerPath, "utf8"));
  assert.deepEqual(counts, expected, "additive Phase 4 migration preserved all counted Phase 3 rows");
  console.log("Verified aggregate counts for all populated Phase 3 tables are unchanged after Phase 4 upgrade.");
} else {
  throw new Error("Use snapshot or verify.");
}
