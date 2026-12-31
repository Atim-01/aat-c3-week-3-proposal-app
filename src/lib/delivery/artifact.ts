import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export async function verifyPrivateApprovedArtifact(
  admin: SupabaseClient,
  storagePath: string,
  expectedSha256: string,
  expectedByteSize: number,
) {
  if (!/^[0-9a-f]{64}$/.test(expectedSha256) || !Number.isInteger(expectedByteSize) || expectedByteSize < 1 || expectedByteSize > 20 * 1024 * 1024) return false;
  const result = await admin.storage.from("proposal-artifacts").download(storagePath);
  if (result.error) return false;
  const bytes = Buffer.from(await result.data.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  return bytes.byteLength === expectedByteSize && digest === expectedSha256 && bytes.subarray(0, 5).toString("ascii") === "%PDF-";
}
