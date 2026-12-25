import { tr } from "../../lib/i18n";
import { gitopsRefs } from "../../lib/gitops";
import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { contextLabel, getState, setState, useStore } from "../../state/store";
import { NAV } from "../resources/catalog";
import { navigate } from "../../services/navigation";
import { openCluster } from "../../services/clusters";
import { openCreate, openLocalTerminal } from "../../services/dock";
import { api } from "../../api";
import { handleError, ssoLogin } from "../../services/sso";

interface Cmd {
  id: string;
  title: string;
  hint?: string;
  run: () => void;
}

function score(q: string, t: string) {
  if (!q) return 1;
  const s = t.toLowerCase();
  const i = s.indexOf(q);
  if (i >= 0) return 100 - i;
  let j = 0;
  for (const ch of s) if (ch === q[j]) j++;
  return j === q.length ? 10 : 0;
}

export function CommandPalette() {
  const open = useStore((s) => s.palette);
  const contexts = useStore((s) => s.contexts);
  const active = useStore((s) => s.active);
  const profiles = useStore((s) => s.settings?.ssoProfiles ?? []);
  const apiRes = useStore((s) => (s.active ? s.apiResources[s.active] ?? [] : []));
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setState((s) => ({ palette: !s.palette }));
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  useEffect(() => {
    if (open) {
      setQ("");
      setI(0);
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [open]);

  const cmds = useMemo<Cmd[]>(() => {
    const out: Cmd[] = [];
    if (active) {
      for (const g of NAV) if (g.title !== "GitOps" || gitopsRefs(apiRes).length) for (const it of g.items) out.push({ id: `nav:${it.id}`, title: it.title, hint: g.title, run: () => navigate(it.id) });
      for (const r of apiRes) if (r.group && r.verbs.includes("list") && !NAV.some((g) => g.items.some((x) => x.title === r.kind))) out.push({ id: `crd:${r.group}/${r.plural}`, title: r.kind, hint: r.group, run: () => navigate("custom", r) });
      out.push({ id: "create", title: tr("Criar recurso a partir de YAML", "Create resource from YAML"), hint: tr("ação", "action"), run: () => openCreate(active) });
      out.push({ id: "pf", title: "Port forwards", hint: tr("Rede", "Network"), run: () => navigate("port-forwards") });
    }
    for (const c of contexts) out.push({ id: `ctx:${c.id}`, title: contextLabel(c), hint: "cluster", run: () => openCluster(c.id, true) });
    for (const c of contexts) out.push({ id: `win:${c.id}`, title: tr(`${contextLabel(c)} em nova janela`, `${contextLabel(c)} in a new window`), hint: tr("janela", "window"), run: () => void api.windowOpen(c.id).catch((e) => handleError(e)) });
    out.push({ id: "term", title: tr("Novo terminal local", "New local terminal"), hint: tr("ação", "action"), run: () => openLocalTerminal(getState().contexts.find((c) => c.id === getState().active) ?? null) });
    for (const p of profiles) out.push({ id: `sso:${p.id}`, title: tr(`Entrar com ${p.name}`, `Log in with ${p.name}`), hint: "SSO", run: () => ssoLogin(p.id) });
    out.push({ id: "catalog", title: tr("Catálogo de clusters", "Cluster catalog"), hint: tr("navegação", "navigation"), run: () => setState({ view: "catalog" }) });
    out.push({ id: "settings", title: tr("Configurações", "Settings"), hint: tr("navegação", "navigation"), run: () => setState({ view: "settings" }) });
    return out;
  }, [contexts, active, profiles, apiRes]);

  const list = useMemo(() => {
    const ql = q.toLowerCase().trim();
    return cmds.map((c) => ({ c, s: Math.max(score(ql, c.title), score(ql, `${c.hint} ${c.title}`) / 2) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 40).map((x) => x.c);
  }, [cmds, q]);

  if (!open) return null;
  const run = (c?: Cmd) => {
    if (!c) return;
    setState({ palette: false });
    c.run();
  };
  return (
    <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setState({ palette: false })}>
      <div className="palette" role="dialog" aria-label={tr("Paleta de comandos", "Command palette")}>
        <div className="palette-input">
          <Search size={16} />
          <input ref={input} value={q} placeholder={tr("Ir para recurso, cluster ou ação…", "Go to a resource, cluster or action…")} onChange={(e) => { setQ(e.target.value); setI(0); }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setState({ palette: false });
              if (e.key === "ArrowDown") { e.preventDefault(); setI((x) => Math.min(list.length - 1, x + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setI((x) => Math.max(0, x - 1)); }
              if (e.key === "Enter") run(list[i]);
            }} />
        </div>
        <div className="palette-list">
          {list.map((c, idx) => (
            <button key={c.id} className={`palette-item ${idx === i ? "on" : ""}`} onMouseEnter={() => setI(idx)} onClick={() => run(c)}>
              <span>{c.title}</span>
              <span className="dim small">{c.hint}</span>
            </button>
          ))}
          {!list.length && <div className="pad dim">{tr("Nada encontrado", "Nothing found")}</div>}
        </div>
      </div>
    </div>
  );
}
