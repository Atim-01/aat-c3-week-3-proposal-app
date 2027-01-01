"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export function InvitationAcceptAction({ token }: { token: string }) {
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState(""); const router = useRouter();
  async function accept() {
    setBusy(true); setMessage("");
    try { const response = await fetch("/api/invitations/accept", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) }); const data = await response.json();
      if (response.ok && data.workspace?.slug) router.push(`/${data.workspace.slug}/overview`);
      else if (response.status === 401) setMessage("Sign in with the verified email address that received this invitation.");
      else setMessage("This invitation is no longer available. Ask the workspace administrator for a new link.");
    } catch { setMessage("We couldn't confirm acceptance. Check your connection and try again."); }
    finally { setBusy(false); }
  }
  return <div className="invitation-actions">{message && <p className="auth-alert is-error" role="alert">{message}</p>}<button className="primary-button auth-submit" type="button" onClick={() => void accept()} disabled={busy}>{busy ? "Accepting…" : "Accept invitation"}</button></div>;
}
