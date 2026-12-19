import { getState, setState } from "../store";
export { showDetail } from "../actions";

export function ssoLoginForActive() {
  const s = getState();
  const ctx = s.contexts.find((c) => c.id === s.active);
  if (ctx?.ssoProfile) setState({ modal: { kind: "sso-login", payload: { profileId: ctx.ssoProfile, contextId: ctx.id } } });
  else setState({ view: "settings" });
}
