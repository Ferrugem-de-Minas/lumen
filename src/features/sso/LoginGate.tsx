import { tr } from "../../lib/i18n";
import { LogIn } from "lucide-react";
import { api } from "../../api";
import { useStore } from "../../state/store";
import { ssoLogin } from "../../services/sso";
import { Button, Spinner } from "../../components/ui";
import { LoginLink } from "./LoginLink";

/** Tela de entrada quando o usuário exigiu login SSO para abrir o app. */
export function LoginGate({ profileId }: { profileId: string }) {
  const profile = useStore((s) => s.settings?.ssoProfiles.find((p) => p.id === profileId));
  const st = useStore((s) => s.sso[profileId]);
  return (
    <div className="gate">
      <div className="gate-card">
        <svg viewBox="0 0 32 32" width="54" height="54" aria-hidden>
          <circle cx="16" cy="16" r="11" fill="none" stroke="#818cf8" strokeWidth="3.2" />
          <polygon points="16,10.5 20.8,13.25 20.8,18.75 16,21.5 11.2,18.75 11.2,13.25" fill="#5eead4" />
        </svg>
        <h1>Lumen</h1>
        <p className="dim">{tr("Entre com sua conta corporativa para acessar os clusters.", "Log in with your company account to access the clusters.")}</p>
        {st?.loggingIn ? (
          <>
            <div className="row gap6"><Spinner small />{tr(" Aguardando o login no navegador…", " Waiting for the login in the browser…")}</div>
            <LoginLink st={st} />
            <Button variant="ghost" onClick={() => api.ssoCancel(profileId)}>{tr("Cancelar", "Cancel")}</Button>
          </>
        ) : (
          <Button variant="primary" icon={<LogIn size={15} />} onClick={() => ssoLogin(profileId)}>{tr("Entrar com ", "Log in with ")}{profile?.name ?? "SSO"}</Button>
        )}
        {st?.error && <p className="small bad-text gate-err">{st.error}</p>}
        <p className="small dim mono">{profile?.issuerUrl}</p>
      </div>
    </div>
  );
}
