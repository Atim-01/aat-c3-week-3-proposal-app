type Kind = "mail" | "verified" | "success" | "warning" | "lock" | "users";
const paths: Record<Kind, string> = {
  mail: "M3.5 6.5h17v11h-17zM4 7l8 6 8-6",
  verified: "M12 3 19 6v5c0 4.4-2.9 7.8-7 10-4.1-2.2-7-5.6-7-10V6zm-3 8.5 2 2 4-4",
  success: "m5 12 4.5 4.5L19 7",
  warning: "M12 3.5 22 20H2zM12 9v5m0 2.5h.01",
  lock: "M5 10h14v10H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v2",
  users: "M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20m6-8a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7m5-6a3 3 0 0 1 0 5.8m2 2.3a3.5 3.5 0 0 1 3 3.4V20",
};

export function AuthStatusIcon({ kind }: { kind: Kind }) {
  const tone = kind === "success" ? " is-success" : kind === "warning" ? " is-error" : "";
  return <span className={`auth-result-icon${tone}`} aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[kind]} /></svg></span>;
}
