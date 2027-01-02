"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { roleLabel } from "@/lib/ui/labels";

type Workspace = { slug: string; name: string };
type IconName = "overview" | "proposals" | "clients" | "review" | "team" | "settings" | "audit" | "operations" | "switch" | "logout" | "menu";
const paths: Record<IconName, string> = {
  overview: "M3 10.5 12 3l9 7.5M5.5 9v11h13V9M9 20v-6h6v6",
  proposals: "M7 3.5h7l4 4V20H7zM14 3.5V8h4M10 12h5M10 15h5",
  clients: "M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20m6-8a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7m5-6a3 3 0 0 1 0 5.8m2 2.3a3.5 3.5 0 0 1 3 3.4V20",
  review: "m5 12 4 4L19 6",
  team: "M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20m6-8a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7m5-6a3 3 0 0 1 0 5.8m2 2.3a3.5 3.5 0 0 1 3 3.4V20",
  settings: "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zm0-5v2m0 13v2m9-8h-2m-14 0H3m15.36-6.36-1.42 1.42M7.06 16.94l-1.42 1.42m12.72 0-1.42-1.42M7.06 7.06 5.64 5.64",
  audit: "M4 4h16v16H4zM8 8h8M8 12h8M8 16h5",
  operations: "M4 19V5m0 14h16M7 15l3-4 3 2 5-6m-3 0h3v3",
  switch: "M8 7h12m0 0-3-3m3 3-3 3M16 17H4m0 0 3 3m-3-3 3-3",
  logout: "M10 4H5v16h5m4-4 4-4-4-4m4 4H9",
  menu: "M4 6h16M4 12h16M4 18h16",
};
const nav: { href: string; label: string; icon: IconName; roles?: string[] }[] = [
  { href: "overview", label: "Overview", icon: "overview" }, { href: "proposals", label: "Proposals", icon: "proposals" }, { href: "clients", label: "Clients", icon: "clients" },
  { href: "review", label: "Approvals", icon: "review", roles: ["owner", "manager"] }, { href: "team", label: "Team & Access", icon: "team", roles: ["owner", "admin"] },
  { href: "settings", label: "Workspace settings", icon: "settings", roles: ["owner", "admin"] }, { href: "audit", label: "Audit & usage", icon: "audit", roles: ["owner", "admin"] }, { href: "operations", label: "Operations", icon: "operations", roles: ["owner", "admin", "manager"] },
];
function Icon({ name, className = "" }: { name: IconName; className?: string }) { return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>; }

export function WorkspaceShell({ children, workspace, workspaceName, role, userName, email, workspaces }: { children: React.ReactNode; workspace: string; workspaceName: string; role: string; userName: string; email: string; workspaces: Workspace[] }) {
  const pathname = usePathname(); const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false); const [accountOpen, setAccountOpen] = useState(false);
  const [accountPosition, setAccountPosition] = useState({ left: 12, bottom: 76 });
  const accountRef = useRef<HTMLDivElement>(null); const accountTrigger = useRef<HTMLButtonElement>(null);
  const current = pathname.split("/").slice(2).filter(Boolean); const section = current[0] ?? "overview";
  const title = nav.find((item) => item.href === section)?.label ?? (section === "proposals" ? "Proposal workspace" : "Proposal review");
  const items = nav.filter((item) => !item.roles || item.roles.includes(role));
  useEffect(() => {
    if (!accountOpen) return;
    const onPointer = (event: PointerEvent) => { if (!accountRef.current?.contains(event.target as Node)) setAccountOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { setAccountOpen(false); accountTrigger.current?.focus(); } };
    document.addEventListener("pointerdown", onPointer); document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [accountOpen]);
  return <div className="app-frame">
    {mobileOpen && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
    <aside className={`app-sidebar${mobileOpen ? " is-open" : ""}`}>
      <Link className="app-brand" href={`/${workspace}/overview`}><span className="app-brand-mark" aria-hidden="true">P</span><span className="app-brand-copy"><b>Proposal Platform</b><small>Create. Review. Deliver.</small></span></Link>
      <div className="workspace-switcher"><span className="nav-overline">WORKSPACE</span><div className="workspace-switcher-control"><select aria-label="Switch workspace" value={workspace} onChange={(event) => router.push(`/${event.target.value}/overview`)}>{workspaces.map((item) => <option key={item.slug} value={item.slug}>{item.name}</option>)}</select><svg className="switcher-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.6 6.1 8 10.5l4.4-4.4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg></div></div>
      <nav className="side-nav" aria-label="Workspace navigation"><span className="nav-overline">WORKSPACE</span>
        {items.slice(0, 4).map((item) => <Link key={item.href} className={`side-link${section === item.href ? " active" : ""}`} href={`/${workspace}/${item.href}`} onClick={() => setMobileOpen(false)} aria-current={section === item.href ? "page" : undefined}><Icon name={item.icon} className="side-icon" /><span>{item.label}</span></Link>)}
        {items.length > 4 && <span className="nav-overline side-nav-section">MANAGE</span>}
        {items.slice(4).map((item) => <Link key={item.href} className={`side-link${section === item.href ? " active" : ""}`} href={`/${workspace}/${item.href}`} onClick={() => setMobileOpen(false)} aria-current={section === item.href ? "page" : undefined}><Icon name={item.icon} className="side-icon" /><span>{item.label}</span></Link>)}
      </nav>
      <div className="sidebar-bottom"><div className="sidebar-user"><span className="avatar" aria-hidden="true">{userName.trim().slice(0, 1).toUpperCase()}</span><div className="user-copy"><b>{userName}</b><small>{roleLabel(role)}</small></div><div className="account-menu" ref={accountRef}><button ref={accountTrigger} type="button" className="account-trigger" aria-label="Account menu" aria-expanded={accountOpen} aria-haspopup="menu" onClick={() => { if (!accountOpen && accountTrigger.current) { const rect = accountTrigger.current.getBoundingClientRect(); const width = Math.min(290, window.innerWidth - 24); setAccountPosition({ left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)), bottom: window.innerHeight - rect.top + 8 }); } setAccountOpen((open) => !open); }}>···</button>{accountOpen && <div className="account-popover" style={{ left: accountPosition.left, bottom: accountPosition.bottom }} role="menu"><div className="account-identity"><span className="avatar" aria-hidden="true">{userName.trim().slice(0, 1).toUpperCase()}</span><strong>{userName}</strong><small>{email}</small><small className="role-label">{roleLabel(role)}</small></div><div className="account-divider" /><Link role="menuitem" href="/workspaces" onClick={() => setAccountOpen(false)}><Icon name="switch" />Switch workspace</Link><form action="/api/auth/logout" method="post"><button role="menuitem" type="submit"><Icon name="logout" />Sign out</button></form></div>}</div></div></div>
    </aside>
    <div className="app-main"><header className="app-topbar"><div className="topbar-left"><button className="mobile-menu-button" aria-label="Open navigation" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}><Icon name="menu" /></button><nav className="breadcrumbs" aria-label="Breadcrumb"><Link href={`/${workspace}/overview`}>{workspaceName}</Link><span aria-hidden="true">›</span><span>{title}</span>{current.length > 1 && <><span aria-hidden="true">›</span><span className="crumb-last">{current.at(-1)?.slice(0, 8)}</span></>}</nav></div><div className="topbar-right"><span className="avatar avatar-small" aria-hidden="true">{userName.trim().slice(0, 1).toUpperCase()}</span><div className="topbar-user"><b>{userName}</b><small>{roleLabel(role)}</small></div></div></header><main className="app-content">{children}</main></div>
  </div>;
}
