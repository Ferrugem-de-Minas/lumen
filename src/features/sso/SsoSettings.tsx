import { tr } from "../../lib/i18n";
import { useState } from "react";
import { Copy, KeyRound, LogIn, LogOut, Plus, Trash2 } from "lucide-react";
import { api } from "../../api";
import { setState, toast, useStore } from "../../state/store";
import { refreshContexts, saveSettings } from "../../services/clusters";
import { ssoLogin } from "../../services/sso";
import { shortTime } from "../../lib/format";
import type { SsoProfile } from "../../api/types";
import { Badge, Button, IconButton, Modal, Spinner } from "../../components/ui";
import { LoginLink } from "./LoginLink";
import { EMPTY_PROFILE, ProfileEditor } from "./ProfileEditor";

export function SsoSettings() {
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
              <div className="profile-id">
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
