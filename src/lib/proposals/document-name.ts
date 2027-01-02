const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const LEGAL_SUFFIX = /[\s,]+(?:ltd|limited|llc|llp|inc|incorporated|plc|corp|corporation|gmbh|pty ltd)\.?$/i;

function clean(value: unknown, limit: number) {
  return Array.from(String(value ?? "").normalize("NFC").replace(ILLEGAL, " ").replace(/\s+/g, " ").trim())
    .slice(0, limit).join("").replace(/^[\s.\-–—]+|[\s.\-–—]+$/g, "");
}

/** Drops the client name where the title only repeats it, such as "… for Kora Pantry Ltd" or "Kora Pantry - …". */
function withoutClient(title: string, client: string) {
  let result = title;
  for (const name of new Set([client, client.replace(LEGAL_SUFFIX, "")])) {
    if (!name) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = result
      .replace(new RegExp(`\\s+(?:for|to|[-–—])\\s+${escaped}(?=$|\\s+[-–—]\\s)`, "iu"), "")
      .replace(new RegExp(`^${escaped}(?:['’]s\\s+|\\s+[-–—]\\s+)`, "iu"), "");
  }
  return result.trim();
}

/** The one filename for an approved PDF: "Client - Proposal title - V2.pdf". Used by downloads and email attachments. */
export function approvedPdfFilename(input: { clientName?: unknown; title?: unknown; versionNo?: unknown }): string {
  const client = clean(input.clientName, 80);
  const titled = clean(String(input.title ?? "").replace(UUID, " "), 120).replace(/[\s\-–—(]+v(?:ersion)?\s*\d+\)?$/i, "");
  const subject = clean(withoutClient(titled, client), 120);
  const title = /\bproposal\b/i.test(subject) ? subject : `${subject} Proposal`.trim();
  const version = Number.isInteger(input.versionNo) && Number(input.versionNo) > 0 ? Number(input.versionNo) : 1;
  return `${[client, title, `V${version}`].filter(Boolean).join(" - ")}.pdf`;
}

export function attachmentDisposition(filename: string): string {
  const ascii = filename.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/["\\%]/g, "");
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
