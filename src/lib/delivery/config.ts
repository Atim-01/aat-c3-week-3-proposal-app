import "server-only";

export type ProposalEmailMode = "mock" | "smtp";

export type SmtpSettings = {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
};

function smtpPort(): number | null {
  const raw = process.env.SMTP_PORT?.trim();
  if (!raw || !/^[0-9]{2,5}$/.test(raw)) return null;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

export function readSmtpSettings(): SmtpSettings | null {
  const host = process.env.SMTP_HOST?.trim() ?? "";
  const port = smtpPort();
  const user = process.env.SMTP_USER?.trim() ?? "";
  const password = process.env.SMTP_PASSWORD ?? "";
  const from = process.env.EMAIL_FROM?.trim() ?? "";
  if (!host || !port || !user || !password || !from) return null;
  return { host, port, user, password, from };
}

export function liveProposalEmailEnabled(): boolean {
  return process.env.EMAIL_ENABLED === "true" && process.env.PHASE5_EMAIL_PROVIDER === "smtp" && readSmtpSettings() !== null;
}

export function proposalEmailDispatchMode(): ProposalEmailMode | null {
  if (process.env.PHASE5_EMAIL_PROVIDER === "mock") return "mock";
  if (liveProposalEmailEnabled()) return "smtp";
  return null;
}
