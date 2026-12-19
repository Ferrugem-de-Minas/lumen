import { Copy, ExternalLink } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "../store";
import type { SsoStatus } from "../types";
import { Button } from "./ui";

/** Enquanto o login espera o navegador, oferece abrir ou copiar o link de novo. */
export function LoginLink({ st }: { st?: SsoStatus }) {
  if (!st?.loggingIn || !st.loginUrl) return null;
  const url = st.loginUrl;
  return (
    <div className="login-link">
      <span className="small dim">O navegador não abriu? Use o link de login:</span>
      <div className="row gap6 center">
        <Button size="sm" icon={<ExternalLink size={13} />} onClick={() => openUrl(url).catch(() => toast("warn", "Não consegui abrir o navegador", "Copie o link e cole no navegador."))}>Abrir de novo</Button>
        <Button size="sm" icon={<Copy size={13} />} onClick={() => navigator.clipboard.writeText(url).then(() => toast("ok", "Link de login copiado"))}>Copiar link</Button>
      </div>
    </div>
  );
}
