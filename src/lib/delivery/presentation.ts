type HistoryItem = { channel: string; status: string; synthetic?: boolean; method?: string | null };

const METHODS: Record<string, string> = { existing_email: "email from another mailbox", secure_portal: "secure portal", in_person: "in person", paper: "paper", other: "other method" };
const STATUSES: Record<string, string> = {
  queued: "waiting to send", sending: "sending", accepted: "sent", delivered: "delivered", confirmed: "confirmed", bounced: "returned",
  failed: "not sent", unknown: "not confirmed", stale: "cancelled", cancelled: "cancelled",
};

export function deliveryHistoryLabel(item: HistoryItem): string {
  if (item.channel === "external_recorded") return `External delivery · ${METHODS[item.method ?? ""] ?? "recorded"}`;
  return `${item.synthetic ? "Test email" : "Email"} · ${STATUSES[item.status] ?? item.status}`;
}

export function deliveryErrorText(code?: string | null): string {
  switch (code) {
    case "smtp_auth_failed": return "The email was not sent because the sending mailbox rejected the sign-in. Ask a workspace owner to check the email settings.";
    case "smtp_rejected":
    case "smtp_recipient_rejected": return "The email was not sent because the mail server rejected it. Check the client email address.";
    case "approved_artifact_unavailable":
    case "approved_artifact_integrity_failed":
    case "approved_artifact_metadata_invalid": return "The email was not sent because the approved PDF could not be verified.";
    default: return "The email was not sent.";
  }
}

export function filenameFromDisposition(header: string | null): string | null {
  const encoded = header?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (!encoded) return null;
  try { return decodeURIComponent(encoded); } catch { return null; }
}

export async function isPdf(blob: Blob): Promise<boolean> {
  return blob.size > 5 && await blob.slice(0, 5).text() === "%PDF-";
}
