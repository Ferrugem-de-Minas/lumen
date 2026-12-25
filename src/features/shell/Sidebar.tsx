import { tr } from "../../lib/i18n";
import { useMemo, useState } from "react";
import { ChevronRight, Network, Search } from "lucide-react";
import { contextLabel, useStore } from "../../state/store";
import { NAV, RESOURCES } from "../resources/catalog";
import { navigate } from "../../services/navigation";
import type { DiscoveredResource } from "../../api/types";
import { gitopsRefs } from "../../lib/gitops";
import { avatarColor, initials } from "../../lib/avatar";

const BUILTIN_GROUPS = new Set(["", "apps", "batch", "autoscaling", "policy", "networking.k8s.io", "storage.k8s.io", "rbac.authorization.k8s.io", "apiextensions.k8s.io", "scheduling.k8s.io", "discovery.k8s.io", "events.k8s.io", "metrics.k8s.io", "coordination.k8s.io", "node.k8s.io", "certificates.k8s.io", "admissionregistration.k8s.io", "apiregistration.k8s.io", "authentication.k8s.io", "authorization.k8s.io", "flowcontrol.apiserver.k8s.io", "resource.k8s.io", "storagemigration.k8s.io", "internal.apiserver.k8s.io"]);

export const STATUS_PT: Record<string, string> = {
  connecting: tr("conectando…", "connecting…"),
  auth_failed: tr("falha de autenticação", "authentication failed"),
  sso_login_required: tr("login SSO necessário", "SSO login required"),
  offline: tr("inacessível", "unreachable"),
  blocked: tr("reconexão pausada", "reconnection paused"),
};

export function Sidebar() {
  const active = useStore((s) => s.active);
  const ctx = useStore((s) => s.contexts.find((c) => c.id === s.active));
  const status = useStore((s) => (s.active ? s.statuses[s.active] : undefined));
  const view = useStore((s) => s.view);
  const customRef = useStore((s) => s.customRef);
  const apiRes = useStore((s) => (active ? s.apiResources[active] ?? [] : []));
  const forwards = useStore((s) => s.forwards.filter((f) => f.context === active).length);
  const unseen = useStore((s) => (active ? s.unseenAlerts[active] ?? 0 : 0));
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState("");

  const customGroups = useMemo(() => {
    const m = new Map<string, DiscoveredResource[]>();
    for (const r of apiRes) {
      if (BUILTIN_GROUPS.has(r.group) || !r.verbs.includes("list")) continue;
      m.set(r.group, [...(m.get(r.group) ?? []), r]);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [apiRes]);

  if (!active || !ctx) return null;
  const f = filter.toLowerCase();
  const match = (t: string) => !f || t.toLowerCase().includes(f);

  return (
    <aside className="sidebar">
      <div className="side-head">
        <span className="avatar" style={{ background: ctx.color ?? avatarColor(ctx.name) }}>{initials(contextLabel(ctx))}</span>
        <div className="side-title">
          <div className="side-name" title={ctx.name}>{contextLabel(ctx)}</div>
          <div className="side-sub"><span className={`status-dot ${status?.status ?? "idle"}`} /> {status?.status === "connected" ? status.version : STATUS_PT[status?.status ?? ""] ?? tr("desconectado", "disconnected")}</div>
        </div>
      </div>
      <div className="side-search">
        <Search size={13} />
        <input placeholder={tr("Filtrar menu", "Filter menu")} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="side-scroll">
        {NAV.filter((g) => g.title !== "GitOps" || gitopsRefs(apiRes).length > 0).map((g) => {
          const items = g.items.filter((i) => match(i.title) || match(g.title));
          if (!items.length) return null;
          const open = !collapsed[g.title] || !!f;
          return (
            <div key={g.title} className="side-group">
              <button className="side-group-head" onClick={() => setCollapsed((c) => ({ ...c, [g.title]: !c[g.title] }))}>
                <ChevronRight size={12} className={open ? "rot" : ""} />
                {g.title}
              </button>
              {open && items.map((i) => (
                <button key={i.id} className={`side-item ${view === i.id ? "on" : ""}`} onClick={() => navigate(i.id)}>
                  {i.title}
                  {i.id === "pod-monitor" && unseen > 0 && <span className="count alert" title={tr(`${unseen} alertas novos`, `${unseen} new alerts`)}>{unseen}</span>}
                </button>
              ))}
              {open && g.title === tr("Rede", "Network") && (
                <button className={`side-item ${view === "port-forwards" ? "on" : ""}`} onClick={() => navigate("port-forwards")}>
                  <Network size={12} /> Port forwards {forwards > 0 && <span className="count">{forwards}</span>}
                </button>
              )}
            </div>
          );
        })}
        {customGroups.map(([group, list]) => {
          const items = list.filter((r) => match(r.kind) || match(group));
          if (!items.length) return null;
          const open = collapsed[group] === false || !!f;
          return (
            <div key={group} className="side-group">
              <button className="side-group-head" onClick={() => setCollapsed((c) => ({ ...c, [group]: c[group] === false }))}>
                <ChevronRight size={12} className={open ? "rot" : ""} />
                <span className="clip">{group}</span>
              </button>
              {open && items.map((r) => (
                <button key={r.plural} className={`side-item ${view === "custom" && customRef?.plural === r.plural && customRef.group === r.group ? "on" : ""}`} onClick={() => navigate("custom", r)}>
                  {r.kind}
                </button>
              ))}
            </div>
          );
        })}
        {RESOURCES && null}
      </div>
    </aside>
  );
}
