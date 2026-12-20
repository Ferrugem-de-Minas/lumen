import { tr } from "../lib/i18n";
import { api } from "../api";
import { errCode, errMessage } from "../api/gateway";
import { getState, setState, toast } from "../state/store";

/** Trata erros de chamadas a clusters: oferece o login SSO quando a sessão expirou. */
export function handleError(e: unknown, title = tr("Erro", "Error")) {
  const code = errCode(e);
  if (code === "sso_login_required") {
    const active = getState().active;
    const ctx = getState().contexts.find((c) => c.id === active);
    if (ctx?.ssoProfile) {
      setState({ modal: { kind: "sso-login", payload: { profileId: ctx.ssoProfile, contextId: ctx.id } } });
      return;
    }
  }
  toast("bad", title, errMessage(e));
}

export async function ssoLogin(profileId: string) {
  try {
    const s = await api.ssoLogin(profileId);
    setState((st) => ({ sso: { ...st.sso, [profileId]: s } }));
    toast("ok", tr("Login SSO concluído", "SSO login complete"), s.user?.email ?? s.user?.preferred_username ?? undefined);
    return true;
  } catch (e) {
    if (!errMessage(e).includes(tr("cancelado", "canceled"))) toast("bad", tr("Login SSO falhou", "SSO login failed"), errMessage(e));
    return false;
  }
}

export function ssoLoginForActive() {
  const s = getState();
  const ctx = s.contexts.find((c) => c.id === s.active);
  if (ctx?.ssoProfile) setState({ modal: { kind: "sso-login", payload: { profileId: ctx.ssoProfile, contextId: ctx.id } } });
  else setState({ view: "settings" });
}
