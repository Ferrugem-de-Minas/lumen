import { tr } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, FileCode2, Folder, Plus, ScrollText, SquareTerminal, X } from "lucide-react";
import { api } from "../../api";
import { errMessage } from "../../api/gateway";
import { closeDockTab, getState, setState, toast, useStore, type DockTab } from "../../state/store";
import { openLocalTerminal } from "../../services/dock";
import { TerminalView } from "../terminal/Terminal";
import { LogsView } from "../logs/LogsView";
import { WorkloadLogsView } from "../logs/WorkloadLogsView";
import { FilesView } from "../files/FilesView";
import { YamlEditor } from "../../components/YamlEditor";
import { Button, IconButton } from "../../components/ui";

export function Dock() {
  const dock = useStore((s) => s.dock);
  const active = useStore((s) => s.active);
  const ctx = useStore((s) => s.contexts.find((c) => c.id === s.active) ?? null);
  const drag = useRef<{ y: number; h: number } | null>(null);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      if (!drag.current) return;
      const h = Math.min(window.innerHeight - 160, Math.max(140, drag.current.h + (drag.current.y - e.clientY)));
      setState((s) => ({ dock: { ...s.dock, height: h } }));
    };
    const up = () => (drag.current = null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, []);

  if (!dock.tabs.length) return null;
  const toggle = () => setState((s) => ({ dock: { ...s.dock, open: !s.dock.open } }));

  return (
    <div className={`dock ${dock.open ? "open" : "closed"}`} style={{ height: dock.open ? dock.height : 36 }}>
      {dock.open && <div className="dock-resize" onPointerDown={(e) => (drag.current = { y: e.clientY, h: dock.height })} />}
      <div className="dock-tabs">
        {dock.tabs.map((t) => (
          <div
            key={t.id}
            className={`dock-tab ${dock.active === t.id ? "on" : ""}`}
            onClick={() => setState((s) => ({ dock: { ...s.dock, active: t.id, open: true } }))}
            onAuxClick={(e) => e.button === 1 && closeDockTab(t.id)}
          >
            {t.kind === "terminal" ? <SquareTerminal size={13} /> : t.kind === "logs" ? <ScrollText size={13} /> : t.kind === "files" ? <Folder size={13} /> : <FileCode2 size={13} />}
            <span className="dock-tab-title">{t.title}</span>
            <button className="dock-x" title={tr("Fechar aba", "Close tab")} onClick={(e) => { e.stopPropagation(); closeDockTab(t.id); }}><X size={12} /></button>
          </div>
        ))}
        <IconButton title={tr("Novo terminal local", "New local terminal")} onClick={() => openLocalTerminal(active ? ctx : null)}><Plus size={14} /></IconButton>
        <div className="spacer" />
        <IconButton title={dock.open ? tr("Recolher", "Collapse") : tr("Expandir", "Expand")} onClick={toggle}>{dock.open ? <ChevronDown size={15} /> : <ChevronUp size={15} />}</IconButton>
      </div>
      <div className="dock-body" style={{ display: dock.open ? "block" : "none" }}>
        {dock.tabs.map((t) => (
          <div key={t.id} className="dock-pane" style={{ display: dock.active === t.id ? "flex" : "none" }}>
            <DockPane tab={t} visible={dock.open && dock.active === t.id} />
          </div>
        ))}
      </div>
    </div>
  );
}

function DockPane({ tab, visible }: { tab: DockTab; visible: boolean }) {
  switch (tab.kind) {
    case "terminal":
      return <TerminalView tab={tab} visible={visible} />;
    case "logs":
      return tab.workload ? <WorkloadLogsView tab={tab} visible={visible} /> : <LogsView tab={tab} visible={visible} />;
    case "files":
      return <FilesView tab={tab} />;
    case "edit":
      return <EditPane tab={tab} />;
    case "create":
      return <CreatePane tab={tab} />;
  }
}

function EditPane({ tab }: { tab: Extract<DockTab, { kind: "edit" }> }) {
  const [text, setText] = useState("");
  const [orig, setOrig] = useState("");
  const [busy, setBusy] = useState(false);
  const dark = useStore((s) => s.settings?.theme !== "light");
  const load = () =>
    api.yaml(tab.ctx, tab.ref, tab.namespace, tab.name).then((y) => {
      setText(y);
      setOrig(y);
    }).catch((e) => toast("bad", tr("Não consegui carregar o YAML", "Couldn't load the YAML"), errMessage(e)));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const saveIt = async () => {
    setBusy(true);
    try {
      await api.replaceYaml(tab.ctx, tab.ref, tab.namespace, tab.name, text);
      toast("ok", `${tab.ref.kind} ${tab.name} salvo`);
      await load();
    } catch (e) {
      toast("bad", tr("O cluster recusou a alteração", "The cluster refused the change"), errMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const dirty = text !== orig;
  return (
    <div className="editor-pane">
      <div className="editor-bar">
        <span className="mono small dim">{tab.ref.kind} · {tab.namespace ? `${tab.namespace}/` : ""}{tab.name}</span>
        {dirty && <span className="badge warn">{tr("alterado", "modified")}</span>}
        <div className="spacer" />
        <Button size="sm" variant="ghost" onClick={load}>{tr("Recarregar", "Reload")}</Button>
        <Button size="sm" variant="primary" onClick={saveIt} busy={busy} disabled={!dirty}>{tr("Salvar (⌘S)", "Save (⌘S)")}</Button>
      </div>
      <YamlEditor value={text} onChange={setText} onSave={saveIt} dark={dark} />
    </div>
  );
}

const TEMPLATE = `apiVersion: v1
kind: ConfigMap
metadata:
  name: ${tr("exemplo", "example")}
data:
  ${tr("chave: valor", "key: value")}
`;

function CreatePane({ tab }: { tab: Extract<DockTab, { kind: "create" }> }) {
  const [text, setText] = useState(tab.initial ?? TEMPLATE);
  const [busy, setBusy] = useState(false);
  const dark = useStore((s) => s.settings?.theme !== "light");
  const apply = async () => {
    setBusy(true);
    try {
      const sel = getState().selectedNs[tab.ctx] ?? [];
      const res = await api.applyYaml(tab.ctx, text, sel.length === 1 ? sel[0] : null);
      const bad = res.filter((r) => !r.ok);
      if (!bad.length) {
        toast("ok", `Aplicado: ${res.map((r) => `${r.kind}/${r.name}`).join(", ")}`);
        closeDockTab(tab.id);
      } else {
        toast("bad", tr(`${bad.length} de ${res.length} documentos falharam`, `${bad.length} of ${res.length} documents failed`), bad.map((b) => `${b.kind}/${b.name}: ${b.message}`).join("\n"));
      }
    } catch (e) {
      toast("bad", tr("Não consegui aplicar", "Couldn't apply"), errMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="editor-pane">
      <div className="editor-bar">
        <span className="small dim">{tr("Cole um ou mais documentos YAML (separados por ---). Aplicado com server-side apply.", "Paste one or more YAML documents (separated by ---). Applied with server-side apply.")}</span>
        <div className="spacer" />
        <Button size="sm" variant="primary" onClick={apply} busy={busy}>{tr("Aplicar (⌘S)", "Apply (⌘S)")}</Button>
      </div>
      <YamlEditor value={text} onChange={setText} onSave={apply} dark={dark} />
    </div>
  );
}
