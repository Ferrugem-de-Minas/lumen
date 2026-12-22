import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppWindow, Check, ChevronDown, Command, Layers, Plus, RefreshCw, SquareTerminal, Unplug } from "lucide-react";
import { contextLabel, setState, useStore } from "../../state/store";
import { disconnectCluster, loadNamespaces, openCluster } from "../../services/clusters";
import { openCreate, openLocalTerminal } from "../../services/dock";
import { api } from "../../api";
import { isMainWindow } from "../../lib/window";
import { handleError } from "../../services/sso";
import { NAV, RESOURCES } from "../resources/catalog";
import { McpButton } from "../../mcp/McpPanel";
import { Button, IconButton } from "../../components/ui";

function viewTitle(view: string, customKind?: string) {
  if (view === "custom") return customKind ?? tr("Recurso", "Resource");
  if (RESOURCES[view]) return RESOURCES[view].title;
  for (const g of NAV) for (const i of g.items) if (i.id === view) return i.title;
  if (view === "port-forwards") return "Port forwards";
  return view;
}

export function Topbar() {
  const active = useStore((s) => s.active);
  const ctx = useStore((s) => s.contexts.find((c) => c.id === s.active));
  const view = useStore((s) => s.view);
  const customRef = useStore((s) => s.customRef);
  const status = useStore((s) => (s.active ? s.statuses[s.active] : undefined));
  const inCluster = active && view !== "catalog" && view !== "settings";

  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="crumbs">
        {inCluster ? (
          <>
            <span className="crumb">{contextLabel(ctx)}</span>
            <span className="crumb-sep">/</span>
            <span className="crumb strong">{viewTitle(view, customRef?.kind)}</span>
          </>
        ) : (
          <span className="crumb strong">{view === "settings" ? tr("Configurações", "Settings") : tr("Catálogo", "Catalog")}</span>
        )}
      </div>
      <div className="spacer" />
      {inCluster && status?.status === "connected" && <NamespacePicker ctx={active!} />}
      {inCluster && status?.status === "connected" && (
        <Button size="sm" icon={<Plus size={14} />} onClick={() => openCreate(active!)}>{tr("Criar", "Create")}</Button>
      )}
      {inCluster && (
        <>
          <IconButton title={tr("Reconectar", "Reconnect")} onClick={() => openCluster(active!, true)}><RefreshCw size={15} /></IconButton>
          <IconButton title={tr("Desconectar", "Disconnect")} onClick={() => disconnectCluster(active!)}><Unplug size={15} /></IconButton>
        </>
      )}
      <IconButton title={tr("Terminal local", "Local terminal")} onClick={() => openLocalTerminal(inCluster ? ctx ?? null : null)}><SquareTerminal size={15} /></IconButton>
      <IconButton title={tr("Nova janela", "New window")} onClick={() => api.windowOpen(inCluster ? active : null, inCluster && view !== "custom" ? view : null).catch((e) => handleError(e))}><AppWindow size={15} /></IconButton>
      {isMainWindow() && <McpButton className="btn ghost sm" />}
      <button className="palette-hint" onClick={() => setState({ palette: true })} title={tr("Paleta de comandos", "Command palette")}>
        <Command size={12} /> K
      </button>
    </header>
  );
}

function NamespacePicker({ ctx }: { ctx: string }) {
  const all = useStore((s) => s.namespaces[ctx] ?? []);
  const sel = useStore((s) => s.selectedNs[ctx] ?? []);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, []);
  useEffect(() => {
    if (open && !all.length) loadNamespaces(ctx);
  }, [open, all.length, ctx]);
  const list = useMemo(() => all.filter((n) => n.includes(q.toLowerCase())), [all, q]);
  const set = (v: string[]) => setState((s) => ({ selectedNs: { ...s.selectedNs, [ctx]: v } }));
  const toggle = (n: string, multi: boolean) => set(multi ? (sel.includes(n) ? sel.filter((x) => x !== n) : [...sel, n]) : sel.length === 1 && sel[0] === n ? [] : [n]);
  const label = !sel.length ? tr("Todos os namespaces", "All namespaces") : sel.length === 1 ? sel[0] : `${sel.length} namespaces`;
  return (
    <div className="ns-picker" ref={ref}>
      <button className="ns-btn" onClick={() => setOpen(!open)}>
        <Layers size={13} />
        <span className="clip">{label}</span>
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className="ns-pop">
          <input autoFocus className="input sm" placeholder={tr("Filtrar namespaces", "Filter namespaces")} value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && list[0]) { toggle(list[0], e.metaKey || e.ctrlKey); setOpen(false); } }} />
          <button className={`ns-item ${!sel.length ? "on" : ""}`} onClick={() => { set([]); setOpen(false); }}>
            <Check size={13} className="ck" />{tr(" Todos os namespaces", " All namespaces")}
          </button>
          <div className="ns-list">
            {list.map((n) => (
              <button key={n} className={`ns-item ${sel.includes(n) ? "on" : ""}`} onClick={(e) => { toggle(n, e.metaKey || e.ctrlKey || e.shiftKey); if (!(e.metaKey || e.ctrlKey || e.shiftKey)) setOpen(false); }}>
                <Check size={13} className="ck" /> {n}
              </button>
            ))}
          </div>
          <div className="ns-foot dim small">{tr("Ctrl/⌘ + clique para escolher vários", "Ctrl/⌘ + click to choose several")}</div>
        </div>
      )}
    </div>
  );
}
