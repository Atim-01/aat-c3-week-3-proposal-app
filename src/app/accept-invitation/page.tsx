"use client";
import { useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { Suspense } from "react";
export default function AcceptInvitationPage() { return <Suspense fallback={<main className="auth-page"><p>Loading invitation…</p></main>}><AcceptInvitationForm /></Suspense>; }
function AcceptInvitationForm() {
  const token = useSearchParams().get("token") ?? ""; const router = useRouter(); const [message, setMessage] = useState("Sign in with the verified email address that received this invitation."); const [busy, setBusy] = useState(false);
  async function accept() { setBusy(true); const response = await fetch("/api/invitations/accept", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) }); const result = await response.json(); if (response.ok) router.push(`/${result.workspace.slug}/overview`); else setMessage(result.error ?? "Invitation unavailable."); setBusy(false); }
  return <main className="auth-page"><section className="auth-card"><p className="eyebrow">Workspace invitation</p><h1>Join your team</h1><p>{message}</p><button className="primary-button" onClick={() => void accept()} disabled={!token || busy}>{busy ? "Accepting…" : "Accept invitation"}</button></section></main>;
}
