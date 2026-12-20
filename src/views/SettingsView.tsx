import { tr } from "../lib/i18n";
import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { CheckCircle2, Copy, FolderPlus, KeyRound, LogIn, LogOut, Plus, Trash2, XCircle } from "lucide-react";
import { api, errMessage } from "../api";
import { setState, toast, useStore } from "../store";
import { refreshContexts, saveSettings, ssoLogin } from "../actions";
import { shortTime } from "../lib/format";
import type { AppInfo, SsoProfile } from "../types";
import { Badge, Button, Field, IconButton, Modal, Spinner, Tabs } from "../components/ui";
import { LoginLink } from "../components/LoginLink";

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

export const EMPTY_PROFILE: SsoProfile = {
  id: "",
  name: "Keycloak",
  issuerUrl: "",
  clientId: "kubernetes",
  clientSecret: null,
  scopes: ["openid", "profile", "email", "offline_access"],
  redirectPort: 8000,
  caFile: null,
  useIdToken: true,
  extraAuthParams: {},
};

function SsoSettings() {
  const settings = useStore((s) => s.settings)!;
  const sso = useStore((s) => s.sso);
  const contexts = useStore((s) => s.contexts);
  const [editing, setEditing] = useState<SsoProfile | null>(null);
  const [snippet, setSnippet] = useState<string | null>(null);

  return (
    <div className="stack">
      <div className="callout">
        <KeyRound size={18} />
        <div>
          <strong>{tr("Login único com Keycloak (OIDC)", "Single sign-on with Keycloak (OIDC)")}</strong>
          <p className="small dim">
            {tr("O Lumen abre o navegador, você entra no Keycloak e volta com um token. O token é renovado sozinho e serve para todos os clusters ligados ao perfil. O apiserver precisa confiar no realm (", "Lumen opens the browser, you log in to Keycloak and come back with a token. The token renews itself and works for every cluster linked to the profile. The apiserver must trust the realm (")}<span className="mono">--oidc-issuer-url</span> e{" "}
            <span className="mono">--oidc-client-id</span>{tr("), igual ao que o kubelogin exige.", "), just as kubelogin requires.")}
          </p>
        </div>
      </div>
      <div className="row">
        <h2>{tr("Perfis", "Profiles")}</h2>
        <div className="spacer" />
        <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditing({ ...EMPTY_PROFILE })}>{tr("Novo perfil", "New profile")}</Button>
      </div>
      {!settings.ssoProfiles.length && <div className="dim">{tr("Nenhum perfil ainda. Crie um ou use “Usar SSO” num cluster que já usa kubelogin.", "No profiles yet. Create one, or use “Use SSO” on a cluster that already uses kubelogin.")}</div>}
      {settings.ssoProfiles.map((p) => {
        const st = sso[p.id];
        const bound = contexts.filter((c) => c.ssoProfile === p.id);
        return (
          <div key={p.id} className="profile-card">
            <div className="row">
              <div>
                <div className="strong">{p.name}</div>
                <div className="mono small dim">{p.issuerUrl} · client {p.clientId}</div>
              </div>
              <div className="spacer" />
              {st?.loggedIn ? <Badge tone="ok">{tr("conectado", "connected")}</Badge> : <Badge tone="muted">{tr("desconectado", "disconnected")}</Badge>}
            </div>
            {st?.user && (
              <div className="small">
                {st.user.name ?? st.user.preferred_username} <span className="dim">{st.user.email}</span>
                {st.user.groups?.length ? <span className="dim">{tr(" · grupos: ", " · groups: ")}{st.user.groups.join(", ")}</span> : null}
                <div className="dim">{tr("token até ", "token until ")}{shortTime(st.expiresAt)}{st.refreshExpiresAt ? tr(` · sessão até ${shortTime(st.refreshExpiresAt)}`, ` · session until ${shortTime(st.refreshExpiresAt)}`) : tr(" · sessão offline", " · offline session")}</div>
              </div>
            )}
            {st?.error && <div className="small bad-text">{st.error}</div>}
            <LoginLink st={st} />
            <div className="small dim">{bound.length ? tr(`Usado por: ${bound.map((c) => c.alias || c.name).join(", ")}`, `Used by: ${bound.map((c) => c.alias || c.name).join(", ")}`) : tr("Nenhum cluster ligado ainda (ligue em Ajustes do cluster).", "No cluster linked yet (link one in Cluster settings).")}</div>
            <div className="row gap6">
              {st?.loggingIn ? (
                <Button size="sm" onClick={() => api.ssoCancel(p.id)} icon={<Spinner small />}>{tr("Cancelar login", "Cancel login")}</Button>
              ) : st?.loggedIn ? (
                <Button size="sm" icon={<LogOut size={13} />} onClick={() => api.ssoLogout(p.id).then((s) => setState((x) => ({ sso: { ...x.sso, [p.id]: s } })))}>{tr("Sair", "Log out")}</Button>
              ) : (
                <Button size="sm" variant="primary" icon={<LogIn size={13} />} onClick={() => ssoLogin(p.id)}>{tr("Entrar", "Log in")}</Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>{tr("Editar", "Edit")}</Button>
              <Button size="sm" variant="ghost" icon={<Copy size={13} />} onClick={() => api.ssoKubeloginSnippet(p.id).then(setSnippet)}>{tr("kubeconfig p/ kubelogin", "kubeconfig for kubelogin")}</Button>
              <div className="spacer" />
              <label className="check small">
                <input type="checkbox" checked={settings.requireSsoProfile === p.id}
                  onChange={(e) => saveSettings((s) => { s.requireSsoProfile = e.target.checked ? p.id : null; })} />
                {tr("pedir login ao abrir o app", "ask for login when the app opens")}
              </label>
              <IconButton danger title={tr("Excluir perfil", "Delete profile")} onClick={() => api.ssoProfileDelete(p.id).then(async (s) => { setState({ settings: s }); await refreshContexts(); })}><Trash2 size={14} /></IconButton>
            </div>
          </div>
        );
      })}
      {editing && <ProfileEditor profile={editing} onClose={() => setEditing(null)} />}
      {snippet && (
        <Modal title={tr("Usuário kubeconfig compatível com kubelogin", "Kubeconfig user compatible with kubelogin")} onClose={() => setSnippet(null)} wide
          footer={<Button variant="primary" icon={<Copy size={13} />} onClick={() => navigator.clipboard.writeText(snippet).then(() => toast("ok", tr("Copiado", "Copied")))}>{tr("Copiar", "Copy")}</Button>}>
          <p className="small dim">{tr("Para usar o mesmo Keycloak no kubectl fora do app (precisa do plugin ", "To use the same Keycloak with kubectl outside the app (requires the plugin ")}<span className="mono">kubectl oidc-login</span>):</p>
          <pre className="code">{snippet}</pre>
        </Modal>
      )}
    </div>
  );
}

export function ProfileEditor({ profile, onClose, onSaved }: { profile: SsoProfile; onClose: () => void; onSaved?: (p: SsoProfile) => void }) {
  const [p, setP] = useState<SsoProfile>(profile);
  const [scopes, setScopes] = useState(profile.scopes.join(" "));
  const [extra, setExtra] = useState(Object.entries(profile.extraAuthParams).map(([k, v]) => `${k}=${v}`).join("&"));
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const full = (): SsoProfile => ({
    ...p,
    scopes: scopes.split(/[\s,]+/).filter(Boolean),
    extraAuthParams: Object.fromEntries(extra.split("&").filter((x) => x.includes("=")).map((x) => x.split("=", 2) as [string, string])),
    clientSecret: p.clientSecret?.trim() ? p.clientSecret : null,
    caFile: p.caFile?.trim() ? p.caFile : null,
  });
  const runTest = async () => {
    setBusy(true);
    try {
      const r = await api.ssoTest(full());
      setTest({ ok: true, text: tr(`Issuer ok: ${r.issuer}${r.pkceS256 ? " · PKCE S256" : " · sem PKCE anunciado"}`, `Issuer ok: ${r.issuer}${r.pkceS256 ? " · PKCE S256" : " · PKCE not announced"}`) });
    } catch (e) {
      setTest({ ok: false, text: errMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  const saveIt = async () => {
    try {
      const saved = await api.ssoProfileSave(full());
      setState({ settings: await api.settingsGet() });
      toast("ok", tr(`Perfil "${saved.name}" salvo`, `Profile "${saved.name}" saved`));
      onSaved?.(saved);
      onClose();
    } catch (e) {
      toast("bad", tr("Não consegui salvar", "Couldn't save"), errMessage(e));
    }
  };
  return (
    <Modal title={p.id ? tr("Editar perfil SSO", "Edit SSO profile") : tr("Novo perfil SSO", "New SSO profile")} onClose={onClose} wide
      footer={<>
        <Button onClick={runTest} busy={busy}>{tr("Testar issuer", "Test issuer")}</Button>
        <div className="spacer" />
        <Button variant="ghost" onClick={onClose}>{tr("Cancelar", "Cancel")}</Button>
        <Button variant="primary" onClick={saveIt}>{tr("Salvar", "Save")}</Button>
      </>}>
      <div className="form-grid">
        <Field label={tr("Nome", "Name")}><input className="input" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} /></Field>
        <Field label="Issuer URL" hint={tr("No Keycloak: https://HOST/realms/NOME_DO_REALM", "In Keycloak: https://HOST/realms/REALM_NAME")}>
          <input className="input mono" placeholder={tr("https://sso.empresa.com/realms/infra", "https://sso.company.com/realms/infra")} value={p.issuerUrl} onChange={(e) => setP({ ...p, issuerUrl: e.target.value })} />
        </Field>
        <Field label="Client ID" hint={tr("O mesmo valor de --oidc-client-id no apiserver", "The same value as --oidc-client-id on the apiserver")}><input className="input mono" value={p.clientId} onChange={(e) => setP({ ...p, clientId: e.target.value })} /></Field>
        <Field label={tr("Client secret (opcional)", "Client secret (optional)")} hint={tr("Só para clientes confidential. Prefira client público com PKCE.", "Only for confidential clients. Prefer a public client with PKCE.")}>
          <input className="input mono" type="password" value={p.clientSecret ?? ""} onChange={(e) => setP({ ...p, clientSecret: e.target.value })} />
        </Field>
        <Field label={tr("Escopos", "Scopes")} hint={tr("offline_access mantém a sessão viva além do SSO Session Idle do Keycloak; groups costuma ser preciso para RBAC por grupo", "offline_access keeps the session alive beyond Keycloak's SSO Session Idle; groups is usually needed for group-based RBAC")}>
          <input className="input mono" value={scopes} onChange={(e) => setScopes(e.target.value)} />
        </Field>
        <Field label={tr("Porta do callback", "Callback port")} hint={tr(`Redirect URI: http://localhost:${p.redirectPort} (cadastre em Valid redirect URIs)`, `Redirect URI: http://localhost:${p.redirectPort} (add it to Valid redirect URIs)`)}>
          <input className="input mono" type="number" value={p.redirectPort} onChange={(e) => setP({ ...p, redirectPort: parseInt(e.target.value) || 8000 })} />
        </Field>
        <Field label={tr("CA do Keycloak (opcional)", "Keycloak CA (optional)")} hint={tr("PEM, se o Keycloak usa certificado interno", "PEM, if Keycloak uses an internal certificate")}>
          <div className="row gap6">
            <input className="input mono" value={p.caFile ?? ""} onChange={(e) => setP({ ...p, caFile: e.target.value })} />
            <Button size="sm" icon={<FolderPlus size={13} />} onClick={async () => { const f = await open({ multiple: false }); if (typeof f === "string") setP({ ...p, caFile: f }); }} />
          </div>
        </Field>
        <Field label={tr("Parâmetros extras da autorização", "Extra authorization parameters")} hint={tr("ex.: kc_idp_hint=azure&prompt=login", "e.g. kc_idp_hint=azure&prompt=login")}>
          <input className="input mono" value={extra} onChange={(e) => setExtra(e.target.value)} />
        </Field>
        <label className="check"><input type="checkbox" checked={p.useIdToken} onChange={(e) => setP({ ...p, useIdToken: e.target.checked })} />{tr(" Enviar o id_token ao cluster (padrão do OIDC no Kubernetes)", " Send the id_token to the cluster (the OIDC default in Kubernetes)")}</label>
      </div>
      {test && <div className={`banner ${test.ok ? "ok" : "bad"}`}>{test.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />} {test.text}</div>}
    </Modal>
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
      <Field label={tr("Tamanho da fonte do terminal", "Terminal font size")}><input className="input" type="number" min={9} max={24} defaultValue={s.terminalFontSize} onBlur={(e) => saveSettings((x) => { x.terminalFontSize = parseInt(e.target.value) || 13; })} /></Field>
      <Field label={tr("Linhas iniciais de log", "Initial log lines")}><input className="input" type="number" min={10} defaultValue={s.logTailLines} onBlur={(e) => saveSettings((x) => { x.logTailLines = parseInt(e.target.value) || 500; })} /></Field>
      <Field label={tr("Imagem do shell de nó", "Node shell image")} hint={tr("Precisa ter nsenter (alpine e busybox têm)", "Must have nsenter (alpine and busybox do)")}><input className="input mono" defaultValue={s.nodeShellImage} onBlur={(e) => saveSettings((x) => { x.nodeShellImage = e.target.value || "docker.io/library/alpine:3.20"; })} /></Field>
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
