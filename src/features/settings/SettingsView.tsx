import { tr } from "../../lib/i18n";
import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderPlus, Trash2 } from "lucide-react";
import { api } from "../../api";
import { setState, useStore } from "../../state/store";
import { refreshContexts, saveSettings } from "../../services/clusters";
import type { AppInfo } from "../../api/types";
import { Badge, Button, Field, IconButton, Spinner, Tabs } from "../../components/ui";
import { SsoSettings } from "../sso/SsoSettings";

export function SettingsView() {
  const [tab, setTab] = useState<"sso" | "general" | "kubeconfigs" | "about">("sso");
  return (
    <div className="view scroll settings">
      <div className="view-head"><div><h1>{tr("Configurações", "Settings")}</h1></div></div>
      <Tabs value={tab} onChange={setTab} items={[
        { id: "sso", label: tr("Login SSO", "SSO login") },
        { id: "general", label: tr("Geral", "General") },
        { id: "kubeconfigs", label: "Kubeconfigs" },
        { id: "about", label: tr("Sobre", "About") },
      ]} />
      <div className="settings-body">
        {tab === "sso" && <SsoSettings />}
        {tab === "general" && <GeneralSettings />}
        {tab === "kubeconfigs" && <KubeconfigSettings />}
        {tab === "about" && <About />}
      </div>
    </div>
  );
}

function GeneralSettings() {
  const s = useStore((x) => x.settings)!;
  return (
    <div className="form-grid narrow">
      <Field label={tr("Tema", "Theme")}>
        <select className="select" value={s.theme} onChange={(e) => saveSettings((x) => { x.theme = e.target.value; })}>
          <option value="dark">{tr("Escuro", "Dark")}</option>
          <option value="light">{tr("Claro", "Light")}</option>
        </select>
      </Field>
      <label className="check"><input type="checkbox" checked={s.closeToTray} onChange={(e) => saveSettings((x) => { x.closeToTray = e.target.checked; })} />{tr(" Ao fechar a janela, manter o Lumen aberto na bandeja do sistema", " When the window is closed, keep Lumen open in the system tray")}</label>
      <Field label={tr("Tamanho da fonte do terminal", "Terminal font size")}><input className="input" type="number" min={9} max={24} defaultValue={s.terminalFontSize} onBlur={(e) => saveSettings((x) => { x.terminalFontSize = parseInt(e.target.value) || 13; })} /></Field>
      <Field label={tr("Linhas iniciais de log", "Initial log lines")}><input className="input" type="number" min={10} defaultValue={s.logTailLines} onBlur={(e) => saveSettings((x) => { x.logTailLines = parseInt(e.target.value) || 500; })} /></Field>
      <Field label={tr("Imagem do shell de nó", "Node shell image")} hint={tr("Precisa ter nsenter (alpine e busybox têm)", "Must have nsenter (alpine and busybox do)")}><input className="input mono" defaultValue={s.nodeShellImage} onBlur={(e) => saveSettings((x) => { x.nodeShellImage = e.target.value || "docker.io/library/alpine:3.20"; })} /></Field>
      <Field label={tr("Imagem do container temporário de arquivos", "Image of the temporary files container")} hint={tr("Para abrir arquivos de pods sem shell. Precisa ter sh, stat, tar e head (busybox tem)", "To open files of pods without a shell. Must have sh, stat, tar and head (busybox does)")}><input className="input mono" defaultValue={s.debugImage} onBlur={(e) => saveSettings((x) => { x.debugImage = e.target.value || "docker.io/library/busybox:1.37"; })} /></Field>
      <Field label={tr("Caminho do helm (opcional)", "helm path (optional)")}><input className="input mono" defaultValue={s.helmPath ?? ""} placeholder={tr("helm do PATH", "helm from the PATH")} onBlur={(e) => saveSettings((x) => { x.helmPath = e.target.value || null; })} /></Field>
    </div>
  );
}

function KubeconfigSettings() {
  const s = useStore((x) => x.settings)!;
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => { api.appInfo().then(setInfo); }, [s.kubeconfigPaths.length]);
  return (
    <div className="stack">
      <p className="dim small">{tr("Sempre lidos: ", "Always read: ")}<span className="mono">$KUBECONFIG</span> {tr("e", "and")} <span className="mono">~/.kube/config</span>{tr(". Pastas são lidas por inteiro (arquivos ocultos ficam de fora).", ". Folders are read in full (hidden files are left out).")}</p>
      {s.kubeconfigPaths.map((p) => (
        <div key={p} className="row path-row">
          <span className="mono small clip">{p}</span>
          <div className="spacer" />
          <IconButton danger title={tr("Remover", "Remove")} onClick={() => api.kubeconfigRemovePath(p).then(async (x) => { setState({ settings: x }); await refreshContexts(); })}><Trash2 size={14} /></IconButton>
        </div>
      ))}
      <div className="row gap6">
        <Button icon={<FolderPlus size={14} />} onClick={async () => { const f = await open({ multiple: false }); if (typeof f === "string") { setState({ settings: await api.kubeconfigAddPath(f) }); await refreshContexts(); } }}>{tr("Adicionar arquivo", "Add file")}</Button>
        <Button icon={<FolderPlus size={14} />} onClick={async () => { const f = await open({ directory: true }); if (typeof f === "string") { setState({ settings: await api.kubeconfigAddPath(f) }); await refreshContexts(); } }}>{tr("Adicionar pasta", "Add folder")}</Button>
      </div>
      {info && (
        <>
          <h3>{tr("Arquivos em uso", "Files in use")}</h3>
          {info.kubeconfigFiles.map((f) => <div key={f} className="mono small">{f}</div>)}
        </>
      )}
    </div>
  );
}

function About() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => { api.appInfo().then(setInfo); }, []);
  if (!info) return <Spinner />;
  const tool = (n: string, p: string | null) => (
    <div className="row gap6"><strong>{n}</strong>{p ? <span className="mono small">{p}</span> : <Badge tone="warn">{tr("não encontrado no PATH", "not found in the PATH")}</Badge>}</div>
  );
  return (
    <div className="stack">
      <div><strong>Lumen</strong> {info.version} · {info.platform}</div>
      <div className="small dim">{tr("Configuração em ", "Configuration in ")}<span className="mono">{info.configDir}</span></div>
      {tool("kubectl", info.kubectl)}
      {tool("helm", info.helm)}
      {tool("kubelogin", info.kubelogin)}
      <p className="small dim">
        {tr("Partes do comportamento foram portadas do Lens (Mirantis) e do Freelens, ambos sob licença MIT. Os avisos de copyright estão em THIRD_PARTY_NOTICES.md.", "Parts of the behavior were ported from Lens (Mirantis) and Freelens, both under the MIT license. The copyright notices are in THIRD_PARTY_NOTICES.md.")}
      </p>
    </div>
  );
}
