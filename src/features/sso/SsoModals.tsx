import { tr } from "../../lib/i18n";
import { LogIn, LogOut, ShieldCheck } from "lucide-react";
import { api } from "../../api";
import { getState, setState, useStore } from "../../state/store";
import { openCluster } from "../../services/clusters";
import { ssoLogin } from "../../services/sso";
import { shortTime } from "../../lib/format";
import { Badge, Button, Modal, Spinner } from "../../components/ui";
import { LoginLink } from "./LoginLink";

export function SsoLoginModal({ profileId, contextId, onClose }: { profileId: string; contextId?: string; onClose: () => void }) {
  const profile = useStore((s) => s.settings?.ssoProfiles.find((p) => p.id === profileId));
  const st = useStore((s) => s.sso[profileId]);
  return (
    <Modal title={tr("Sessão SSO necessária", "SSO session required")} onClose={() => { if (st?.loggingIn) api.ssoCancel(profileId); onClose(); }}
      footer={<>
        <div className="spacer" />
        {st?.loggingIn ? (
          <Button onClick={() => api.ssoCancel(profileId)} icon={<Spinner small />}>{tr("Cancelar", "Cancel")}</Button>
        ) : (
          <Button variant="primary" icon={<LogIn size={14} />} onClick={async () => {
            if (await ssoLogin(profileId)) {
              onClose();
              const id = contextId ?? getState().active;
              if (id) openCluster(id, true);
            }
          }}>{tr("Entrar com ", "Log in with ")}{profile?.name ?? "SSO"}</Button>
        )}
      </>}>
      <div className="sso-modal">
        <ShieldCheck size={34} className="accent-text" />
        <p>{tr("Este cluster usa o login ", "This cluster uses the login ")}<strong>{profile?.name}</strong>{tr(". Sua sessão não existe ou expirou.", ". Your session doesn't exist or has expired.")}</p>
        <p className="small dim">{tr("O navegador vai abrir na página do Keycloak. Depois do login, volte para o Lumen.", "The browser will open the Keycloak page. After logging in, come back to Lumen.")}</p>
        {st?.loggingIn && <p className="small">{tr("Aguardando o retorno do navegador…", "Waiting for the browser…")}</p>}
        <LoginLink st={st} />
        {st?.error && !st.loggingIn && <p className="small bad-text">{st.error}</p>}
      </div>
    </Modal>
  );
}

export function SsoPanel({ onClose }: { onClose: () => void }) {
  const profiles = useStore((s) => s.settings?.ssoProfiles ?? []);
  const sso = useStore((s) => s.sso);
  return (
    <Modal title={tr("Contas SSO", "SSO accounts")} onClose={onClose} footer={<><div className="spacer" /><Button variant="ghost" onClick={() => { setState({ view: "settings", modal: null }); }}>{tr("Gerenciar perfis", "Manage profiles")}</Button></>}>
      <div className="stack">
        {profiles.map((p) => {
          const st = sso[p.id];
          return (
            <div key={p.id} className="profile-card compact">
              <div className="row">
                <div className="avatar sm">{(st?.user?.name ?? p.name).slice(0, 1).toUpperCase()}</div>
                <div className="profile-id">
                  <div className="strong">{st?.user?.name ?? st?.user?.preferred_username ?? p.name}</div>
                  <div className="small dim">{st?.user?.email ?? p.issuerUrl}</div>
                </div>
                <div className="spacer" />
                {st?.loggedIn ? <Badge tone="ok">{tr("ativo até ", "active until ")}{shortTime(st.expiresAt)}</Badge> : <Badge tone="muted">{tr("sem sessão", "no session")}</Badge>}
              </div>
              <div className="row gap6">
                {st?.loggingIn ? <Button size="sm" onClick={() => api.ssoCancel(p.id)}>{tr("Cancelar", "Cancel")}</Button>
                  : st?.loggedIn ? <Button size="sm" icon={<LogOut size={13} />} onClick={() => api.ssoLogout(p.id)}>{tr("Sair", "Log out")}</Button>
                    : <Button size="sm" variant="primary" icon={<LogIn size={13} />} onClick={() => ssoLogin(p.id)}>{tr("Entrar", "Log in")}</Button>}
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
