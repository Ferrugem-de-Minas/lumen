import { tr } from "./lib/i18n";
import { api, errCode, errMessage, onSso } from "./api";
import { getState, newId, openDockTab, setState, toast } from "./store";
import type { ContextInfo, KObject, ResourceRef, Settings } from "./types";

export async function bootstrap() {
  const [settings, contexts, sso, forwards] = await Promise.all([api.settingsGet(), api.contexts(), api.ssoStatus(), api.pfList()]);
  applyTheme(settings.theme);
  setState({
    settings,
    contexts,
    sso: Object.fromEntries(sso.map((s) => [s.profileId, s])),
    forwards,
    ready: true,
  });
  onSso((s) => {
    const prev = getState().sso[s.profileId];
    setState((st) => ({ sso: { ...st.sso, [s.profileId]: s } }));
    // Login concluído: reconecta clusters ligados a esse perfil que estavam esperando o SSO.
    if (s.loggedIn && !prev?.loggedIn) {
      const st = getState();
      for (const c of st.contexts) {
        if (c.ssoProfile === s.profileId && st.statuses[c.id] && st.statuses[c.id].status !== "connected") openCluster(c.id, true);
      }
    }
  });
  // Verificação de saúde a cada 30s (como o Lens). O backend aplica o backoff de
  // autenticação, então um kubelogin não abre abas de login em sequência.
  setInterval(async () => {
    const st = getState();
    for (const [id, cs] of Object.entries(st.statuses)) {
      if (cs.status === "connecting") continue;
      const next = await api.connect(id, false).catch(() => null);
      if (next && next.status !== "blocked") setState((x) => (x.statuses[id] ? { statuses: { ...x.statuses, [id]: next } } : {}));
    }
  }, 30_000);
}

export function applyTheme(theme: string) {
  document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
}

export async function refreshContexts() {
  setState({ contexts: await api.contexts() });
}

export async function saveSettings(mut: (s: Settings) => void) {
  const cur = getState().settings;
  if (!cur) return;
  const next: Settings = structuredClone(cur);
  mut(next);
  const saved = await api.settingsSave(next);
  applyTheme(saved.theme);
  setState({ settings: saved });
  await refreshContexts();
}

export async function openCluster(id: string, manual = true) {
  setState((s) => ({
    active: id,
    view: s.active === id && s.view !== "catalog" && s.view !== "settings" ? s.view : "overview",
    detail: null,
    statuses: { ...s.statuses, [id]: { ...(s.statuses[id] ?? { id, version: null, platform: null, message: null, defaultNamespace: null }), status: "connecting" } },
  }));
  const st = await api.connect(id, manual);
  setState((s) => ({ statuses: { ...s.statuses, [id]: st } }));
  if (st.status === "connected") {
    loadNamespaces(id);
    api.apiResources(id).then((r) => setState((s) => ({ apiResources: { ...s.apiResources, [id]: r } }))).catch(() => {});
  }
  return st;
}

export async function loadNamespaces(id: string) {
  try {
    const ns = await api.namespaces(id);
    setState((s) => ({ namespaces: { ...s.namespaces, [id]: ns.sort() } }));
  } catch (e) {
    toast("warn", tr("Não consegui listar namespaces", "Couldn't list namespaces"), errMessage(e));
  }
}

export async function disconnectCluster(id: string) {
  await api.disconnect(id);
  setState((s) => {
    const statuses = { ...s.statuses };
    delete statuses[id];
    return { statuses, active: s.active === id ? null : s.active, view: s.active === id ? "catalog" : s.view };
  });
}

export function navigate(view: string, customRef: ResourceRef | null = null) {
  setState({ view, customRef, detail: null });
}

export function showDetail(ref: ResourceRef, o: KObject) {
  setState({ detail: { ref, namespace: o.metadata.namespace, name: o.metadata.name } });
}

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

export function openPodShell(ctx: string, pod: KObject, container?: string) {
  const c = container ?? pod.spec?.containers?.[0]?.name;
  openDockTab({
    id: newId(),
    kind: "terminal",
    title: `${pod.metadata.name}${c && (pod.spec?.containers?.length ?? 0) > 1 ? ` · ${c}` : ""}`,
    ctx,
    mode: "pod",
    target: { namespace: pod.metadata.namespace, pod: pod.metadata.name, container: c },
  });
}

export function openNodeShell(ctx: string, node: string) {
  openDockTab({ id: newId(), kind: "terminal", title: tr(`nó ${node}`, `node ${node}`), ctx, mode: "node", target: { node } });
}

export function openLocalTerminal(ctx: ContextInfo | null) {
  openDockTab({ id: newId(), kind: "terminal", title: ctx ? `local · ${ctx.alias || ctx.name}` : "local", ctx: ctx?.id ?? null, mode: "local", target: {} });
}

export function openLogs(ctx: string, pod: KObject, container?: string) {
  const containers = [...(pod.spec?.initContainers ?? []), ...(pod.spec?.containers ?? [])].map((c: any) => c.name);
  const c = container ?? pod.spec?.containers?.[0]?.name ?? containers[0];
  openDockTab({ id: newId(), kind: "logs", title: `logs · ${pod.metadata.name}`, ctx, namespace: pod.metadata.namespace!, pod: pod.metadata.name, containers, container: c });
}

export function openEditor(ctx: string, ref: ResourceRef, o: KObject) {
  openDockTab({ id: newId(), kind: "edit", title: tr(`editar · ${o.metadata.name}`, `edit · ${o.metadata.name}`), ctx, ref, namespace: o.metadata.namespace, name: o.metadata.name });
}

export function openCreate(ctx: string, initial?: string) {
  openDockTab({ id: newId(), kind: "create", title: tr("novo recurso", "new resource"), ctx, initial });
}

export async function startForward(ctx: string, namespace: string, kind: "pod" | "service", name: string, port: number, localPort?: number) {
  try {
    const f = await api.pfStart(ctx, namespace, kind, name, port, localPort ?? null);
    setState((s) => ({ forwards: [...s.forwards, f] }));
    toast("ok", tr(`Port-forward ativo em ${f.url}`, `Port-forward active at ${f.url}`), `${kind}/${name}:${port}`);
    return f;
  } catch (e) {
    handleError(e, tr("Port-forward falhou", "Port-forward failed"));
  }
}

export async function stopForward(id: string) {
  await api.pfStop(id);
  setState((s) => ({ forwards: s.forwards.filter((f) => f.id !== id) }));
}

export function selectedNamespaces(ctx: string | null): string[] {
  if (!ctx) return [];
  return getState().selectedNs[ctx] ?? [];
}
