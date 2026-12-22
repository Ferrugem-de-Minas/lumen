import { api } from "../api";
import { errMessage } from "../api/gateway";
import { disconnectCluster, openCluster, refreshContexts, saveSettings } from "../services/clusters";
import { navigate, showDetail } from "../services/navigation";
import { ssoLogin } from "../services/sso";
import { NAV, RESOURCES } from "../features/resources/catalog";
import { tr } from "../lib/i18n";
import { contextLabel, getState, setState } from "../state/store";
import type { ContextInfo, Settings, SsoProfile } from "../api/types";
import { EMPTY_PROFILE } from "../features/sso/ProfileEditor";
import { absolute, find, HIDDEN, restore, show, type Handler } from "./bridge";
import { metricsSource } from "../lib/metricsSource";
import { clusterInfo, clusterOf, place, refOf } from "./cluster";

const settings = () => getState().settings!;
const profileOf = (wanted: string): SsoProfile => find(settings().ssoProfiles, wanted, (p) => [p.id, p.name], "SSO profile");
const profileId = (wanted: string) => (wanted.trim() ? profileOf(wanted).id : null);

async function refresh(saved?: Settings) {
  setState({ settings: saved ?? (await api.settingsGet()) });
  await refreshContexts();
}

const HEADER_SECRET = /auth|token|key|secret|cookie/i;

const clusterText = (c: ContextInfo) => {
  const { contextSsh, contextMetrics, promptLogin } = settings();
  const ssh = contextSsh[c.id];
  const m = contextMetrics[c.id];
  const st = getState().statuses[c.id];
  return show({
    id: c.id,
    name: c.name,
    nickname: c.alias,
    server: c.server,
    user: c.user,
    default_namespace: c.namespace,
    login: c.ssoProfile ? `SSO profile ${settings().ssoProfiles.find((p) => p.id === c.ssoProfile)?.name}` : c.auth.type,
    login_asks_questions: promptLogin.includes(c.id) || null,
    ssh_server: ssh && { server: ssh.host, port: ssh.port, key_file: ssh.identityFile },
    prometheus: m && {
      url: m.url,
      user: m.username,
      password: m.password && HIDDEN,
      token: m.token && HIDDEN,
      headers: Object.keys(m.headers).length ? Object.fromEntries(Object.entries(m.headers).map(([k, v]) => [k, HEADER_SECRET.test(k) ? HIDDEN : v])) : undefined,
      label_filter: m.filter,
      ca_file: m.caFile,
    },
    color: c.color,
    pinned: c.pinned,
    kubeconfig: c.file,
    state: st?.status ?? "not connected",
    version: st?.version,
    message: st?.message ?? c.error,
  });
};

const profileText = (p: SsoProfile) => {
  const st = getState().sso[p.id];
  return show({
    id: p.id,
    name: p.name,
    issuer_url: p.issuerUrl,
    client_id: p.clientId,
    confidential: !!p.clientSecret,
    scopes: p.scopes,
    callback_port: p.redirectPort,
    ca_file: p.caFile,
    use_id_token: p.useIdToken,
    extra_parameters: p.extraAuthParams,
    logged_in: !!st?.loggedIn,
    login_in_progress: st?.loggingIn || null,
    user: st?.user && { name: st.user.name ?? st.user.preferred_username, email: st.user.email, groups: st.user.groups },
    error: st?.error,
    clusters: getState().contexts.filter((c) => c.ssoProfile === p.id).map(contextLabel),
    required_on_open: settings().requireSsoProfile === p.id,
  });
};

/** Muda as preferências e sabe voltar. */
async function change(label: string, call: Parameters<Handler>[1], mut: (s: Settings) => void) {
  const before = structuredClone(settings());
  await saveSettings(mut);
  call.done(label, restore(api.settingsGet, settings(), () => saveSettings((s) => void Object.assign(s, before))));
}

/** Checks the lists and column keys given to hidden_columns, and says which ones exist. */
function checkColumns(given: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [list, keys] of Object.entries(given ?? {})) {
    const def = RESOURCES[list];
    if (!def) throw new Error(`unknown list "${list}"; use one of: ${Object.keys(RESOURCES).join(", ")}`);
    const valid = def.columns.map((c) => c.key);
    const wrong = keys.filter((k) => !valid.includes(k));
    if (wrong.length) throw new Error(`unknown column ${wrong.map((k) => `"${k}"`).join(", ")} in ${list}; its columns are: ${valid.join(", ")} (name is always shown)`);
    out[list] = valid.filter((k) => keys.includes(k));
  }
  return out;
}

export const settingsTools: Record<string, Handler> = {
  list_clusters: async (a) => {
    await refreshContexts();
    const q = (a.search ?? "").toLowerCase();
    return getState().contexts.filter((c) => `${c.name} ${c.alias ?? ""} ${c.server ?? ""} ${c.cluster}`.toLowerCase().includes(q)).map(clusterText).join("\n") || "No clusters found. Use add_kubeconfig.";
  },

  connect_cluster: async (a) => {
    const c = clusterInfo(a.cluster);
    const st = await openCluster(c.id, true);
    if (st.status === "connected") return `connected to ${contextLabel(c)}, Kubernetes ${st.version}, default namespace ${st.defaultNamespace ?? "default"}`;
    throw new Error(`${st.status}: ${st.message ?? ""}${st.status === "sso_login_required" ? `. Use sso_login with the profile "${settings().ssoProfiles.find((p) => p.id === c.ssoProfile)?.name}"` : ""}${st.status === "auth_failed" && c.auth.type === "exec" && !c.ssoProfile && !settings().promptLogin.includes(c.id) ? '. If the login program asks for a password or MFA code, use edit_cluster with "login_asks_questions" and connect again' : ""}`);
  },

  disconnect_cluster: async (a, call) => {
    const c = clusterInfo(a.cluster);
    await disconnectCluster(c.id);
    call.done(tr(`Desconectado de "${contextLabel(c)}"`, `Disconnected from "${contextLabel(c)}"`));
    return "disconnected";
  },

  edit_cluster: async (a, call) => {
    const c = clusterInfo(a.cluster);
    const sso = a.sso_profile === undefined ? undefined : profileId(a.sso_profile);
    const put = (m: Record<string, string>, v: string | null | undefined) => {
      if (v === undefined) return;
      if (v) m[c.id] = v;
      else delete m[c.id];
    };
    const ssh = a.ssh_server === undefined ? undefined : a.ssh_server?.server?.trim()
      ? { host: a.ssh_server.server.trim(), port: a.ssh_server.port ?? null, identityFile: a.ssh_server.key_file ? absolute(a.ssh_server.key_file) : null }
      : null;
    let metrics = a.prometheus === undefined ? undefined : a.prometheus?.url === "" ? null : metricsSource(settings().contextMetrics[c.id]);
    if (metrics) {
      const p = a.prometheus;
      if (Object.values(p.headers ?? {}).some((v) => String(v).includes(HIDDEN))) throw new Error(`"headers" has "${HIDDEN}", which is where the app hid a secret; leave headers out to keep them`);
      // A saved credential must not follow the address to another server.
      if (p.url !== undefined && p.url !== metrics.url) metrics = { ...metricsSource(), filter: metrics.filter, url: p.url };
      if (p.user !== undefined) metrics.username = p.user || null;
      if (p.headers) metrics.headers = Object.fromEntries(Object.entries(p.headers).map(([k, v]) => [k, String(v)]));
      if (p.label_filter !== undefined) metrics.filter = p.label_filter;
      if (p.ca_file !== undefined) metrics.caFile = p.ca_file ? absolute(p.ca_file) : null;
      if (!metrics.url) throw new Error('missing "url" in "prometheus"');
      const typed = async (label: string) => (await call.ask(tr(`${label} do Prometheus de "${contextLabel(c)}"`, `${label} of the Prometheus of "${contextLabel(c)}"`), [metrics!.url], tr("Salvar", "Save"), [{ key: "value", label, secret: true }])).value;
      if (p.type_password) metrics.password = await typed(tr("Senha", "Password"));
      if (p.type_token) metrics.token = await typed("Token");
    }
    await change(tr(`Cluster "${contextLabel(c)}" ajustado`, `Cluster "${contextLabel(c)}" changed`), call, (s) => {
      put(s.contextAlias, a.nickname?.trim());
      put(s.contextColor, a.color?.trim());
      put(s.contextSso, sso);
      if (a.login_asks_questions !== undefined) s.promptLogin = [...s.promptLogin.filter((x) => x !== c.id), ...(a.login_asks_questions ? [c.id] : [])];
      if (ssh) s.contextSsh[c.id] = ssh;
      else if (ssh === null) delete s.contextSsh[c.id];
      if (metrics) s.contextMetrics[c.id] = metrics;
      else if (metrics === null) delete s.contextMetrics[c.id];
      if (a.pinned !== undefined) s.pinnedContexts = a.pinned ? [...new Set([...s.pinnedContexts, c.id])] : s.pinnedContexts.filter((x) => x !== c.id);
    });
    const tested = metrics ? await api.metricsCheck(c.id, metrics).then((n) => (n ? "" : "\nthe Prometheus answered, but has no data about this cluster; check label_filter"), (e) => `\nthe Prometheus did not answer: ${errMessage(e)}`) : "";
    return clusterText(clusterInfo(c.id)) + tested;
  },

  add_kubeconfig: async (a, call) => {
    if (!!a.path === !!a.yaml) throw new Error('use "path" or "yaml"');
    if (a.yaml && !a.name) throw new Error('"yaml" needs "name"');
    const before = new Set(settings().kubeconfigPaths);
    await refresh(a.path ? await api.kubeconfigAddPath(absolute(a.path)) : await api.kubeconfigAddText(a.name, a.yaml));
    const added = settings().kubeconfigPaths.filter((p) => !before.has(p));
    for (const p of added) {
      call.done(tr(`Kubeconfig ${p} adicionado`, `Kubeconfig ${p} added`), async () => {
        const there = settings().kubeconfigPaths.includes(p);
        await refresh(await api.kubeconfigRemovePath(p));
        return there;
      });
    }
    return added.length ? `added ${added.join(", ")}. Clusters: ${getState().contexts.map(contextLabel).join(", ")}` : "this kubeconfig had already been added";
  },

  remove_kubeconfig: async (a, call) => {
    const path = find(settings().kubeconfigPaths, a.path, (p) => [p], "added kubeconfig");
    await call.confirm(tr("Parar de usar este kubeconfig?", "Stop using this kubeconfig?"), [path, tr("O arquivo não é apagado.", "The file is not deleted.")], tr("Remover", "Remove"));
    await refresh(await api.kubeconfigRemovePath(path));
    call.done(tr(`Kubeconfig ${path} removido`, `Kubeconfig ${path} removed`), async () => (await refresh(await api.kubeconfigAddPath(path)), true));
    return "removed";
  },

  // ---------- SSO ----------
  list_sso_profiles: async () => {
    const sso = await api.ssoStatus();
    setState({ sso: Object.fromEntries(sso.map((s) => [s.profileId, s])) });
    return settings().ssoProfiles.map(profileText).join("\n") || "There are no SSO profiles.";
  },

  save_sso_profile: async (a, call) => {
    const old = a.profile ? profileOf(a.profile) : null;
    const p: SsoProfile = { ...(old ?? EMPTY_PROFILE) };
    if (a.name !== undefined) p.name = a.name;
    if (a.issuer_url !== undefined) p.issuerUrl = a.issuer_url;
    if (a.client_id !== undefined) p.clientId = a.client_id;
    if (a.scopes) p.scopes = a.scopes;
    if (a.callback_port) p.redirectPort = a.callback_port;
    if (a.ca_file !== undefined) p.caFile = a.ca_file ? absolute(a.ca_file) : null;
    if (a.use_id_token !== undefined) p.useIdToken = a.use_id_token;
    if (a.extra_parameters) p.extraAuthParams = Object.fromEntries(Object.entries(a.extra_parameters).map(([k, v]) => [k, String(v)]));
    if (a.remove_client_secret) p.clientSecret = null;
    if (a.type_client_secret) p.clientSecret = (await call.ask(tr(`Client secret de "${p.name}"`, `Client secret of "${p.name}"`), [p.issuerUrl], tr("Salvar", "Save"), [{ key: "value", label: "Client secret", secret: true }])).value;
    const saved = await api.ssoProfileSave(p);
    await refresh();
    const read = async () => (await api.settingsGet()).ssoProfiles.find((x) => x.id === saved.id);
    call.done(
      tr(`Perfil SSO "${saved.name}" salvo`, `SSO profile "${saved.name}" saved`),
      restore(read, saved, async () => {
        if (old) await api.ssoProfileSave(old);
        else await api.ssoProfileDelete(saved.id);
        await refresh();
      }),
    );
    return profileText(saved);
  },

  test_sso_profile: async (a) => show(await api.ssoTest(profileOf(a.profile))),

  delete_sso_profile: async (a, call) => {
    const p = profileOf(a.profile);
    const { contextSso, requireSsoProfile } = settings();
    const linked = Object.keys(contextSso).filter((c) => contextSso[c] === p.id);
    await call.confirm(tr(`Excluir o perfil SSO "${p.name}"?`, `Delete the SSO profile "${p.name}"?`), [p.issuerUrl, tr(`${linked.length} clusters usam este perfil.`, `${linked.length} clusters use this profile.`)], tr("Excluir", "Delete"));
    await refresh(await api.ssoProfileDelete(p.id));
    call.done(tr(`Perfil SSO "${p.name}" excluído`, `SSO profile "${p.name}" deleted`), async () => {
      await api.ssoProfileSave(p);
      await refresh();
      await saveSettings((s) => {
        for (const c of linked) s.contextSso[c] ??= p.id;
        s.requireSsoProfile ??= requireSsoProfile;
      });
      return true;
    });
    return `deleted "${p.name}". undo brings it back, but the user will have to log in again`;
  },

  sso_login: async (a, call) => {
    const p = profileOf(a.profile);
    call.onCancel(() => void api.ssoCancel(p.id));
    const ok = await ssoLogin(p.id);
    const st = getState().sso[p.id];
    if (!ok) throw new Error(`the login did not finish${st?.error ? `: ${st.error}` : ""}`);
    call.done(tr(`Login em "${p.name}"`, `Logged in to "${p.name}"`));
    return `logged in as ${st?.user?.email ?? st?.user?.preferred_username ?? "the user"}`;
  },

  sso_logout: async (a, call) => {
    const p = profileOf(a.profile);
    await call.confirm(tr(`Sair de "${p.name}"?`, `Log out of "${p.name}"?`), [p.issuerUrl], tr("Sair", "Log out"));
    const st = await api.ssoLogout(p.id);
    setState((s) => ({ sso: { ...s.sso, [p.id]: st } }));
    call.done(tr(`Saiu de "${p.name}"`, `Logged out of "${p.name}"`));
    return "logged out";
  },

  cancel_sso_login: async (a) => {
    await api.ssoCancel(profileOf(a.profile).id);
    return "canceled";
  },

  import_sso_from_cluster: async (a, call) => {
    const c = clusterInfo(a.cluster);
    const before = structuredClone(settings());
    const p = await api.ssoImportKubelogin(c.id);
    await refresh();
    call.done(tr(`Perfil SSO "${p.name}" criado a partir de "${contextLabel(c)}"`, `SSO profile "${p.name}" created from "${contextLabel(c)}"`), restore(api.settingsGet, settings(), () => saveSettings((s) => void Object.assign(s, before))));
    return profileText(p);
  },

  sso_kubeconfig: async (a) => {
    const p = profileOf(a.profile);
    const text = await api.ssoKubeloginSnippet(p.id);
    return p.clientSecret ? text.replaceAll(p.clientSecret, "‹hidden›") : text;
  },

  // ---------- preferências e navegação ----------
  view_settings: async () => {
    const s = settings();
    const info = await api.appInfo();
    return show({
      theme: s.theme,
      terminal_font_size: s.terminalFontSize,
      log_lines: s.logTailLines,
      node_shell_image: s.nodeShellImage,
      files_container_image: s.debugImage,
      helm_path: s.helmPath,
      close_to_tray: s.closeToTray,
      hidden_columns: Object.keys(s.hiddenColumns ?? {}).length ? s.hiddenColumns : undefined,
      login_on_open: s.ssoProfiles.find((p) => p.id === s.requireSsoProfile)?.name,
      added_kubeconfigs: s.kubeconfigPaths,
      kubeconfig_files_in_use: info.kubeconfigFiles,
      version: info.version,
      config_folder: info.configDir,
      kubectl: info.kubectl,
      helm: info.helm,
      kubelogin: info.kubelogin,
    });
  },

  edit_settings: async (a, call) => {
    const login = a.login_on_open === undefined ? undefined : profileId(a.login_on_open);
    if (a.helm_path) absolute(a.helm_path);
    const columns = a.hidden_columns === undefined ? undefined : checkColumns(a.hidden_columns);
    await change(tr("Preferências alteradas", "Preferences changed"), call, (s) => {
      if (a.theme) s.theme = a.theme;
      if (a.terminal_font_size) s.terminalFontSize = a.terminal_font_size;
      if (a.log_lines) s.logTailLines = a.log_lines;
      if (a.node_shell_image) s.nodeShellImage = a.node_shell_image;
      if (a.files_container_image) s.debugImage = a.files_container_image;
      if (a.helm_path !== undefined) s.helmPath = a.helm_path || null;
      if (login !== undefined) s.requireSsoProfile = login;
      if (a.close_to_tray !== undefined) s.closeToTray = a.close_to_tray;
      if (columns) s.hiddenColumns = { ...(s.hiddenColumns ?? {}), ...columns };
    });
    return settingsTools.view_settings({}, call);
  },

  open_page: async (a) => {
    const page = a.page?.trim().toLowerCase();
    if (!page && !a.name) throw new Error('missing "page", or "kind" and "name"');
    if (page === "catalog" || page === "settings") {
      navigate(page);
      return `showing ${page}`;
    }
    const c = clusterOf(a.cluster);
    if (getState().active !== c.id) setState({ active: c.id });
    if (a.name) {
      const ref = await refOf(c.id, a.kind ?? page ?? "");
      const ns = place(ref, a.namespace);
      const o = await api.get(c.id, ref, ns, a.name);
      const def = Object.entries(RESOURCES).find(([, d]) => d.ref.kind === ref.kind && d.ref.group === ref.group);
      navigate(def ? def[0] : "custom", def ? null : ref);
      showDetail(ref, o);
      return `showing ${ref.kind} ${a.name}`;
    }
    if (page === "port-forwards" || NAV.some((g) => g.items.some((i) => i.id === page))) {
      navigate(page!);
      return `showing ${page}`;
    }
    const ref = await refOf(c.id, page!);
    const def = Object.entries(RESOURCES).find(([, d]) => d.ref.kind === ref.kind && d.ref.group === ref.group);
    navigate(def ? def[0] : "custom", def ? null : ref);
    return `showing ${ref.plural}`;
  },
};

