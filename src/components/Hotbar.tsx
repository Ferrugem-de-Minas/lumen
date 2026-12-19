import { LayoutGrid, Settings, ShieldCheck, ShieldAlert } from "lucide-react";
import { contextLabel, setState, useStore } from "../store";
import { openCluster } from "../actions";

const PALETTE = ["#6366f1", "#0ea5e9", "#14b8a6", "#22c55e", "#eab308", "#f97316", "#ef4444", "#ec4899", "#a855f7", "#64748b"];

export function avatarColor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

export function initials(name: string) {
  const parts = name.replace(/^(arn:aws:eks:[^:]+:\d+:cluster\/|gke_[^_]+_[^_]+_)/, "").split(/[-_.@/\s]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? parts[0]?.[1] ?? "")).toUpperCase();
}

export function Hotbar() {
  const contexts = useStore((s) => s.contexts);
  const statuses = useStore((s) => s.statuses);
  const active = useStore((s) => s.active);
  const view = useStore((s) => s.view);
  const sso = useStore((s) => s.sso);
  const profiles = useStore((s) => s.settings?.ssoProfiles ?? []);
  const shown = contexts.filter((c) => c.pinned || statuses[c.id]);
  const anyLogged = profiles.some((p) => sso[p.id]?.loggedIn);

  return (
    <nav className="hotbar" aria-label="Clusters">
      <div className="logo" title="Lumen">
        <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden>
          <circle cx="16" cy="16" r="11" fill="none" stroke="url(#lg)" strokeWidth="3.2" />
          <polygon points="16,10.5 20.8,13.25 20.8,18.75 16,21.5 11.2,18.75 11.2,13.25" fill="#5eead4" />
          <defs><linearGradient id="lg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#a5b4fc" /><stop offset="1" stopColor="#6366f1" /></linearGradient></defs>
        </svg>
      </div>
      <button className={`hot-btn ${view === "catalog" ? "on" : ""}`} title="Catálogo de clusters" onClick={() => setState({ view: "catalog", detail: null })}>
        <LayoutGrid size={18} />
      </button>
      <div className="hot-sep" />
      <div className="hot-list">
        {shown.map((c) => {
          const st = statuses[c.id]?.status;
          return (
            <button
              key={c.id}
              className={`hot-cluster ${active === c.id && view !== "catalog" && view !== "settings" ? "on" : ""}`}
              title={`${contextLabel(c)}${st ? ` · ${st}` : ""}`}
              onClick={() => openCluster(c.id, !statuses[c.id] || st !== "connected")}
            >
              <span className="avatar sm" style={{ background: c.color ?? avatarColor(c.name) }}>{initials(contextLabel(c))}</span>
              <span className={`hot-dot ${st ?? "idle"}`} />
            </button>
          );
        })}
      </div>
      <div className="spacer-v" />
      {profiles.length > 0 && (
        <button className="hot-btn" title={anyLogged ? "SSO: conectado" : "SSO: fazer login"} onClick={() => setState({ modal: { kind: "sso-panel" } })}>
          {anyLogged ? <ShieldCheck size={18} className="ok-text" /> : <ShieldAlert size={18} className="warn-text" />}
        </button>
      )}
      <button className={`hot-btn ${view === "settings" ? "on" : ""}`} title="Configurações" onClick={() => setState({ view: "settings", detail: null })}>
        <Settings size={18} />
      </button>
    </nav>
  );
}
