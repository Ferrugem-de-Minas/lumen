import { tr } from "../../lib/i18n";
import { useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { ClipboardPaste, FolderPlus, KeyRound, Pin, PinOff, Plug, Search, Settings2, ShieldCheck, SquareTerminal } from "lucide-react";
import { api } from "../../api";
import { errMessage } from "../../api/gateway";
import { contextLabel, setState, toast, useStore } from "../../state/store";
import { openCluster, refreshContexts, saveSettings } from "../../services/clusters";
import { openLocalTerminal } from "../../services/dock";
import type { ContextInfo } from "../../api/types";
import { Badge, Button, Empty, IconButton } from "../../components/ui";
import { avatarColor, initials } from "../../lib/avatar";

export function authLabel(c: ContextInfo, profileName?: string): { text: string; tone: "info" | "muted" | "ok" | "warn" } {
  if (c.ssoProfile) return { text: `SSO · ${profileName ?? "Keycloak"}`, tone: "ok" };
  switch (c.auth.type) {
    case "exec":
      return { text: c.auth.plugin || "exec", tone: c.auth.kubelogin ? "info" : "muted" };
    case "oidcAuthProvider":
      return { text: "OIDC (auth-provider)", tone: "info" };
    case "clientCertificate":
      return { text: tr("certificado", "certificate"), tone: "muted" };
    case "token":
    case "tokenFile":
      return { text: "token", tone: "muted" };
    case "basic":
      return { text: tr("usuário/senha", "username/password"), tone: "warn" };
    case "authProvider":
      return { text: c.auth.name, tone: "muted" };
    default:
      return { text: tr("sem credencial", "no credential"), tone: "warn" };
  }
}

export function CatalogView() {
  const contexts = useStore((s) => s.contexts);
  const statuses = useStore((s) => s.statuses);
  const profiles = useStore((s) => s.settings?.ssoProfiles ?? []);
  const [q, setQ] = useState("");
  const groups = useMemo(() => {
    const ql = q.toLowerCase();
    const list = contexts.filter((c) => !ql || `${c.name} ${c.alias ?? ""} ${c.server ?? ""} ${c.cluster}`.toLowerCase().includes(ql));
    const m = new Map<string, ContextInfo[]>();
    for (const c of list) m.set(c.file, [...(m.get(c.file) ?? []), c]);
    return [...m.entries()];
  }, [contexts, q]);

  const addFile = async () => {
    const p = await open({ multiple: false, directory: false, title: tr("Escolha um kubeconfig", "Choose a kubeconfig") });
    if (typeof p === "string") {
      await api.kubeconfigAddPath(p).then((s) => setState({ settings: s }));
      await refreshContexts();
    }
  };
  const addFolder = async () => {
    const p = await open({ multiple: false, directory: true, title: tr("Pasta com kubeconfigs", "Folder with kubeconfigs") });
    if (typeof p === "string") {
      await api.kubeconfigAddPath(p).then((s) => setState({ settings: s }));
      await refreshContexts();
    }
  };

  return (
    <div className="view scroll catalog">
      <div className="hero">
        <div>
          <h1>Clusters</h1>
          <p className="dim">{contexts.length}{tr(" contextos em ", " contexts in ")}{new Set(contexts.map((c) => c.file)).size} kubeconfigs</p>
        </div>
        <div className="spacer" />
        <div className="search lg">
          <Search size={15} />
          <input autoFocus placeholder={tr("Buscar cluster", "Search clusters")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Button icon={<FolderPlus size={14} />} onClick={addFile}>{tr("Arquivo", "File")}</Button>
        <Button icon={<FolderPlus size={14} />} onClick={addFolder}>{tr("Pasta", "Folder")}</Button>
        <Button icon={<ClipboardPaste size={14} />} onClick={() => setState({ modal: { kind: "paste-kubeconfig" } })}>{tr("Colar", "Paste")}</Button>
      </div>

      {!contexts.length && (
        <Empty icon={<Plug size={30} />} title={tr("Nenhum kubeconfig encontrado", "No kubeconfig found")}>
          {tr("O Lumen lê ", "Lumen reads ")}<span className="mono">$KUBECONFIG</span> {tr("e", "and")} <span className="mono">~/.kube/config</span>{tr(". Adicione um arquivo, uma pasta ou cole um kubeconfig.", ". Add a file or a folder, or paste a kubeconfig.")}
        </Empty>
      )}

      {groups.map(([file, list]) => (
        <section key={file} className="cat-group">
          <div className="cat-file mono small dim">{file}</div>
          <div className="cat-grid">
            {list.map((c) => {
              const st = statuses[c.id];
              const prof = profiles.find((p) => p.id === c.ssoProfile);
              const a = authLabel(c, prof?.name);
              return (
                <div key={c.id} className={`cat-card ${c.error ? "invalid" : ""}`} onDoubleClick={() => !c.error && openCluster(c.id)}>
                  <div className="cat-top">
                    <div className="avatar" style={{ background: c.color ?? avatarColor(c.name) }}>{initials(contextLabel(c))}</div>
                    <div className="cat-names">
                      <div className="cat-name" title={c.name}>{contextLabel(c)}</div>
                      {c.alias && <div className="dim small clip">{c.name}</div>}
                    </div>
                    <span className={`status-dot ${st?.status ?? "idle"}`} title={st?.message ?? st?.status ?? tr("desconectado", "disconnected")} />
                  </div>
                  <div className="mono small dim clip" title={c.server ?? ""}>{c.server ?? tr("sem server", "no server")}</div>
                  <div className="row gap6 wrap">
                    <Badge tone={a.tone}>{a.text}</Badge>
                    {c.namespace && <Badge tone="muted">ns {c.namespace}</Badge>}
                    {c.isCurrent && <Badge tone="info">{tr("atual", "current")}</Badge>}
                  </div>
                  {c.error && <div className="small bad-text">{c.error}</div>}
                  {st?.message && st.status !== "connected" && <div className="small warn-text clip2" title={st.message}>{st.message}</div>}
                  <div className="cat-actions">
                    <Button size="sm" variant="primary" disabled={!!c.error} busy={st?.status === "connecting"} onClick={() => openCluster(c.id)}>
                      {st?.status === "connected" ? tr("Abrir", "Open") : tr("Conectar", "Connect")}
                    </Button>
                    {c.auth.type === "exec" && c.auth.kubelogin && !c.ssoProfile && (
                      <Button size="sm" icon={<KeyRound size={13} />} title={tr("Usar o login SSO do Lumen em vez de chamar o kubelogin", "Use Lumen's SSO login instead of calling kubelogin")}
                        onClick={async () => {
                          try {
                            const p = await api.ssoImportKubelogin(c.id);
                            setState({ settings: await api.settingsGet() });
                            await refreshContexts();
                            toast("ok", tr(`Perfil SSO "${p.name}" criado e ligado`, `SSO profile "${p.name}" created and linked`), tr("Faça login uma vez e todos os contextos desse issuer usam o mesmo token.", "Log in once and all contexts for this issuer use the same token."));
                          } catch (e) {
                            toast("bad", tr("Não consegui importar", "Couldn't import"), errMessage(e));
                          }
                        }}>
                        {tr("Usar SSO", "Use SSO")}
                      </Button>
                    )}
                    <div className="spacer" />
                    <IconButton title={tr("Terminal local com este kubeconfig", "Local terminal with this kubeconfig")} onClick={() => openLocalTerminal(c)}><SquareTerminal size={14} /></IconButton>
                    <IconButton title={c.pinned ? tr("Desafixar da barra", "Unpin from the bar") : tr("Fixar na barra", "Pin to the bar")} onClick={() => saveSettings((s) => {
                      s.pinnedContexts = c.pinned ? s.pinnedContexts.filter((x) => x !== c.id) : [...s.pinnedContexts, c.id];
                    })}>
                      {c.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                    </IconButton>
                    <IconButton title={tr("Ajustes do cluster", "Cluster settings")} onClick={() => setState({ modal: { kind: "cluster-settings", payload: { id: c.id } } })}><Settings2 size={14} /></IconButton>
                  </div>
                  {prof && <div className="sso-line small"><ShieldCheck size={12} />{tr(" autenticado pelo perfil ", " authenticated by the profile ")}{prof.name}</div>}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
