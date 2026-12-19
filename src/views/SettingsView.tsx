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
      <div className="view-head"><div><h1>Configurações</h1></div></div>
      <Tabs value={tab} onChange={setTab} items={[
        { id: "sso", label: "Login SSO" },
        { id: "general", label: "Geral" },
        { id: "kubeconfigs", label: "Kubeconfigs" },
        { id: "about", label: "Sobre" },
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
          <strong>Login único com Keycloak (OIDC)</strong>
          <p className="small dim">
            O Lumen abre o navegador, você entra no Keycloak e volta com um token. O token é renovado sozinho e serve para todos os
            clusters ligados ao perfil. O apiserver precisa confiar no realm (<span className="mono">--oidc-issuer-url</span> e{" "}
            <span className="mono">--oidc-client-id</span>), igual ao que o kubelogin exige.
          </p>
        </div>
      </div>
      <div className="row">
        <h2>Perfis</h2>
        <div className="spacer" />
        <Button variant="primary" icon={<Plus size={14} />} onClick={() => setEditing({ ...EMPTY_PROFILE })}>Novo perfil</Button>
      </div>
      {!settings.ssoProfiles.length && <div className="dim">Nenhum perfil ainda. Crie um ou use “Usar SSO” num cluster que já usa kubelogin.</div>}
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
              {st?.loggedIn ? <Badge tone="ok">conectado</Badge> : <Badge tone="muted">desconectado</Badge>}
            </div>
            {st?.user && (
              <div className="small">
                {st.user.name ?? st.user.preferred_username} <span className="dim">{st.user.email}</span>
                {st.user.groups?.length ? <span className="dim"> · grupos: {st.user.groups.join(", ")}</span> : null}
                <div className="dim">token até {shortTime(st.expiresAt)}{st.refreshExpiresAt ? ` · sessão até ${shortTime(st.refreshExpiresAt)}` : " · sessão offline"}</div>
              </div>
            )}
            {st?.error && <div className="small bad-text">{st.error}</div>}
            <LoginLink st={st} />
            <div className="small dim">{bound.length ? `Usado por: ${bound.map((c) => c.alias || c.name).join(", ")}` : "Nenhum cluster ligado ainda (ligue em Ajustes do cluster)."}</div>
            <div className="row gap6">
              {st?.loggingIn ? (
                <Button size="sm" onClick={() => api.ssoCancel(p.id)} icon={<Spinner small />}>Cancelar login</Button>
              ) : st?.loggedIn ? (
                <Button size="sm" icon={<LogOut size={13} />} onClick={() => api.ssoLogout(p.id).then((s) => setState((x) => ({ sso: { ...x.sso, [p.id]: s } })))}>Sair</Button>
              ) : (
                <Button size="sm" variant="primary" icon={<LogIn size={13} />} onClick={() => ssoLogin(p.id)}>Entrar</Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>Editar</Button>
              <Button size="sm" variant="ghost" icon={<Copy size={13} />} onClick={() => api.ssoKubeloginSnippet(p.id).then(setSnippet)}>kubeconfig p/ kubelogin</Button>
              <div className="spacer" />
              <label className="check small">
                <input type="checkbox" checked={settings.requireSsoProfile === p.id}
                  onChange={(e) => saveSettings((s) => { s.requireSsoProfile = e.target.checked ? p.id : null; })} />
                pedir login ao abrir o app
              </label>
              <IconButton danger title="Excluir perfil" onClick={() => api.ssoProfileDelete(p.id).then(async (s) => { setState({ settings: s }); await refreshContexts(); })}><Trash2 size={14} /></IconButton>
            </div>
          </div>
        );
      })}
      {editing && <ProfileEditor profile={editing} onClose={() => setEditing(null)} />}
      {snippet && (
        <Modal title="Usuário kubeconfig compatível com kubelogin" onClose={() => setSnippet(null)} wide
          footer={<Button variant="primary" icon={<Copy size={13} />} onClick={() => navigator.clipboard.writeText(snippet).then(() => toast("ok", "Copiado"))}>Copiar</Button>}>
          <p className="small dim">Para usar o mesmo Keycloak no kubectl fora do app (precisa do plugin <span className="mono">kubectl oidc-login</span>):</p>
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
      setTest({ ok: true, text: `Issuer ok: ${r.issuer}${r.pkceS256 ? " · PKCE S256" : " · sem PKCE anunciado"}` });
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
      toast("ok", `Perfil "${saved.name}" salvo`);
      onSaved?.(saved);
      onClose();
    } catch (e) {
      toast("bad", "Não consegui salvar", errMessage(e));
    }
  };
  return (
    <Modal title={p.id ? "Editar perfil SSO" : "Novo perfil SSO"} onClose={onClose} wide
      footer={<>
        <Button onClick={runTest} busy={busy}>Testar issuer</Button>
        <div className="spacer" />
        <Button variant="ghost" onClick={onClose}>Cancelar</Button>
        <Button variant="primary" onClick={saveIt}>Salvar</Button>
      </>}>
      <div className="form-grid">
        <Field label="Nome"><input className="input" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} /></Field>
        <Field label="Issuer URL" hint="No Keycloak: https://HOST/realms/NOME_DO_REALM">
          <input className="input mono" placeholder="https://sso.empresa.com/realms/infra" value={p.issuerUrl} onChange={(e) => setP({ ...p, issuerUrl: e.target.value })} />
        </Field>
        <Field label="Client ID" hint="O mesmo valor de --oidc-client-id no apiserver"><input className="input mono" value={p.clientId} onChange={(e) => setP({ ...p, clientId: e.target.value })} /></Field>
        <Field label="Client secret (opcional)" hint="Só para clientes confidential. Prefira client público com PKCE.">
          <input className="input mono" type="password" value={p.clientSecret ?? ""} onChange={(e) => setP({ ...p, clientSecret: e.target.value })} />
        </Field>
        <Field label="Escopos" hint="offline_access mantém a sessão viva além do SSO Session Idle do Keycloak; groups costuma ser preciso para RBAC por grupo">
          <input className="input mono" value={scopes} onChange={(e) => setScopes(e.target.value)} />
        </Field>
        <Field label="Porta do callback" hint={`Redirect URI: http://localhost:${p.redirectPort} (cadastre em Valid redirect URIs)`}>
          <input className="input mono" type="number" value={p.redirectPort} onChange={(e) => setP({ ...p, redirectPort: parseInt(e.target.value) || 8000 })} />
        </Field>
        <Field label="CA do Keycloak (opcional)" hint="PEM, se o Keycloak usa certificado interno">
          <div className="row gap6">
            <input className="input mono" value={p.caFile ?? ""} onChange={(e) => setP({ ...p, caFile: e.target.value })} />
            <Button size="sm" icon={<FolderPlus size={13} />} onClick={async () => { const f = await open({ multiple: false }); if (typeof f === "string") setP({ ...p, caFile: f }); }} />
          </div>
        </Field>
        <Field label="Parâmetros extras da autorização" hint="ex.: kc_idp_hint=azure&prompt=login">
          <input className="input mono" value={extra} onChange={(e) => setExtra(e.target.value)} />
        </Field>
        <label className="check"><input type="checkbox" checked={p.useIdToken} onChange={(e) => setP({ ...p, useIdToken: e.target.checked })} /> Enviar o id_token ao cluster (padrão do OIDC no Kubernetes)</label>
      </div>
      {test && <div className={`banner ${test.ok ? "ok" : "bad"}`}>{test.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />} {test.text}</div>}
    </Modal>
  );
}

function GeneralSettings() {
  const s = useStore((x) => x.settings)!;
  return (
    <div className="form-grid narrow">
      <Field label="Tema">
        <select className="select" value={s.theme} onChange={(e) => saveSettings((x) => { x.theme = e.target.value; })}>
          <option value="dark">Escuro</option>
          <option value="light">Claro</option>
        </select>
      </Field>
      <Field label="Tamanho da fonte do terminal"><input className="input" type="number" min={9} max={24} defaultValue={s.terminalFontSize} onBlur={(e) => saveSettings((x) => { x.terminalFontSize = parseInt(e.target.value) || 13; })} /></Field>
      <Field label="Linhas iniciais de log"><input className="input" type="number" min={10} defaultValue={s.logTailLines} onBlur={(e) => saveSettings((x) => { x.logTailLines = parseInt(e.target.value) || 500; })} /></Field>
      <Field label="Imagem do shell de nó" hint="Precisa ter nsenter (alpine e busybox têm)"><input className="input mono" defaultValue={s.nodeShellImage} onBlur={(e) => saveSettings((x) => { x.nodeShellImage = e.target.value || "docker.io/library/alpine:3.20"; })} /></Field>
      <Field label="Caminho do helm (opcional)"><input className="input mono" defaultValue={s.helmPath ?? ""} placeholder="helm do PATH" onBlur={(e) => saveSettings((x) => { x.helmPath = e.target.value || null; })} /></Field>
    </div>
  );
}

function KubeconfigSettings() {
  const s = useStore((x) => x.settings)!;
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => { api.appInfo().then(setInfo); }, [s.kubeconfigPaths.length]);
  return (
    <div className="stack">
      <p className="dim small">Sempre lidos: <span className="mono">$KUBECONFIG</span> e <span className="mono">~/.kube/config</span>. Pastas são lidas por inteiro (arquivos ocultos ficam de fora).</p>
      {s.kubeconfigPaths.map((p) => (
        <div key={p} className="row path-row">
          <span className="mono small clip">{p}</span>
          <div className="spacer" />
          <IconButton danger title="Remover" onClick={() => api.kubeconfigRemovePath(p).then(async (x) => { setState({ settings: x }); await refreshContexts(); })}><Trash2 size={14} /></IconButton>
        </div>
      ))}
      <div className="row gap6">
        <Button icon={<FolderPlus size={14} />} onClick={async () => { const f = await open({ multiple: false }); if (typeof f === "string") { setState({ settings: await api.kubeconfigAddPath(f) }); await refreshContexts(); } }}>Adicionar arquivo</Button>
        <Button icon={<FolderPlus size={14} />} onClick={async () => { const f = await open({ directory: true }); if (typeof f === "string") { setState({ settings: await api.kubeconfigAddPath(f) }); await refreshContexts(); } }}>Adicionar pasta</Button>
      </div>
      {info && (
        <>
          <h3>Arquivos em uso</h3>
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
    <div className="row gap6"><strong>{n}</strong>{p ? <span className="mono small">{p}</span> : <Badge tone="warn">não encontrado no PATH</Badge>}</div>
  );
  return (
    <div className="stack">
      <div><strong>Lumen</strong> {info.version} · {info.platform}</div>
      <div className="small dim">Configuração em <span className="mono">{info.configDir}</span></div>
      {tool("kubectl", info.kubectl)}
      {tool("helm", info.helm)}
      {tool("kubelogin", info.kubelogin)}
      <p className="small dim">
        Partes do comportamento foram portadas do Lens (Mirantis) e do Freelens, ambos sob licença MIT. Os avisos de copyright estão em
        THIRD_PARTY_NOTICES.md.
      </p>
    </div>
  );
}
