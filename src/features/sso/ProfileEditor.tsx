import { tr } from "../../lib/i18n";
import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { CheckCircle2, FolderPlus, XCircle } from "lucide-react";
import { api } from "../../api";
import { errMessage } from "../../api/gateway";
import { setState, toast } from "../../state/store";
import type { SsoProfile } from "../../api/types";
import { Button, Field, Modal } from "../../components/ui";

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
