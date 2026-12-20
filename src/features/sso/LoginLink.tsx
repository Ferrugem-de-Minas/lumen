import { tr } from "../../lib/i18n";
import { Copy, ExternalLink } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "../../state/store";
import type { SsoStatus } from "../../api/types";
import { Button } from "../../components/ui";

/** Enquanto o login espera o navegador, oferece abrir ou copiar o link de novo. */
export function LoginLink({ st }: { st?: SsoStatus }) {
  if (!st?.loggingIn || !st.loginUrl) return null;
  const url = st.loginUrl;
  return (
    <div className="login-link">
      <span className="small dim">{tr("O navegador não abriu? Use o link de login:", "Browser didn't open? Use the login link:")}</span>
      <div className="row gap6 center">
        <Button size="sm" icon={<ExternalLink size={13} />} onClick={() => openUrl(url).catch(() => toast("warn", tr("Não consegui abrir o navegador", "Couldn't open the browser"), tr("Copie o link e cole no navegador.", "Copy the link and paste it into the browser.")))}>{tr("Abrir de novo", "Open again")}</Button>
        <Button size="sm" icon={<Copy size={13} />} onClick={() => navigator.clipboard.writeText(url).then(() => toast("ok", tr("Link de login copiado", "Login link copied")))}>{tr("Copiar link", "Copy link")}</Button>
      </div>
    </div>
  );
}
