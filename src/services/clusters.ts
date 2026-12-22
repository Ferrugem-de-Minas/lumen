import { tr } from "../lib/i18n";
import { api, onDisconnected, onPrompt, onSettings, onSso } from "../api";
import { errMessage } from "../api/gateway";
import { getState, setState, toast } from "../state/store";
import type { Settings } from "../api/types";
import { navigate } from "./navigation";

declare global {
  interface Window {
    /** Set by the backend on the windows it opens: what to show first. */
    __LUMEN_OPEN__?: string;
  }
}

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
  onSettings(async () => {
    const fresh = await api.settingsGet();
    applyTheme(fresh.theme);
    setState({ settings: fresh });
    await refreshContexts();
  });
  onDisconnected(dropCluster);
  onPrompt((p) => setState((s) => ({ prompts: [...s.prompts.filter((x) => x.id !== p.id), ...(p.open ? [p] : [])] })));
  // A window opened on a cluster or page.
  const asked = new URLSearchParams(window.__LUMEN_OPEN__ ?? "");
  const wanted = contexts.find((c) => c.id === asked.get("context"));
  if (wanted) openCluster(wanted.id, true).then(() => asked.get("view") && navigate(asked.get("view")!));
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
    // Going back to a cluster that is already connected (the hotbar) only checks it again
    // in the background, so its pages and pod monitor don't start over.
    statuses: !manual && s.statuses[id]?.status === "connected"
      ? s.statuses
      : { ...s.statuses, [id]: { ...(s.statuses[id] ?? { id, version: null, platform: null, message: null, defaultNamespace: null }), status: "connecting" } },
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
  dropCluster(id);
}

function dropCluster(id: string) {
  setState((s) => {
    const statuses = { ...s.statuses };
    delete statuses[id];
    return { statuses, active: s.active === id ? null : s.active, view: s.active === id ? "catalog" : s.view };
  });
}

/** The login plugin of this cluster asks questions: show them, and connect. */
export async function signInWithPrompt(id: string) {
  await saveSettings((s) => {
    if (!s.promptLogin.includes(id)) s.promptLogin.push(id);
  });
  return openCluster(id, true);
}
