export function sha256Hex(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const hex = value.startsWith("\\x") ? value.slice(2) : value;
  return /^[0-9a-f]{64}$/i.test(hex) ? hex.toLowerCase() : null;
}

export async function hashFileSha256(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
