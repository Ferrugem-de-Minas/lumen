import { listen } from "@tauri-apps/api/event";
import type { AppInfo, ApplyResult, ClusterStatus, ContextInfo, DiscoveredResource, FileEntry, FileTarget, ForwardInfo, HistorySeries, HistoryTarget, KObject, LogMsg, LogOptions, MetricsSource, Overview, PromptMsg, ResourceRef, Settings, SsoProfile, SsoStatus, Usage, WorkloadRef } from "./types";
import { call, channel } from "./gateway";

export const api = {
  settingsGet: () => call<Settings>("settings_get"),
  settingsSave: (settings: Settings) => call<Settings>("settings_save", { settings }),
  kubeconfigAddPath: (path: string) => call<Settings>("kubeconfig_add_path", { path }),
  kubeconfigRemovePath: (path: string) => call<Settings>("kubeconfig_remove_path", { path }),
  kubeconfigAddText: (name: string, yaml: string) => call<Settings>("kubeconfig_add_text", { name, yaml }),
  contexts: () => call<ContextInfo[]>("contexts_list"),
  appInfo: () => call<AppInfo>("app_info"),

  connect: (id: string, manual: boolean) => call<ClusterStatus>("cluster_connect", { id, manual }),
  disconnect: (id: string) => call<void>("cluster_disconnect", { id }),
  apiResources: (id: string) => call<DiscoveredResource[]>("cluster_api_resources", { id }),
  namespaces: (id: string) => call<string[]>("cluster_namespaces", { id }),
  overview: (id: string) => call<Overview>("cluster_overview", { id }),
  nodeMetrics: (id: string) => call<Record<string, Usage>>("metrics_nodes", { id }),
  podMetrics: (id: string, namespace?: string | null) => call<Record<string, Usage>>("metrics_pods", { id, namespace }),
  history: (id: string, target: HistoryTarget, rangeSecs: number) => call<HistorySeries[]>("metrics_history", { id, target, rangeSecs }),
  metricsCheck: (id: string, source: MetricsSource) => call<number>("metrics_check", { id, source }),

  list: (id: string, res: ResourceRef, namespace?: string | null, selector?: string) =>
    call<KObject[]>("res_list", { id, res, namespace, selector }),
  get: (id: string, res: ResourceRef, namespace: string | null | undefined, name: string) =>
    call<KObject>("res_get", { id, res, namespace, name }),
  yaml: (id: string, res: ResourceRef, namespace: string | null | undefined, name: string) =>
    call<string>("res_yaml", { id, res, namespace, name }),
  replaceYaml: (id: string, res: ResourceRef, namespace: string | null | undefined, name: string, yaml: string) =>
    call<KObject>("res_replace_yaml", { id, res, namespace, name, yaml }),
  applyYaml: (id: string, yaml: string, namespace?: string | null, dryRun = false) => call<ApplyResult[]>("res_apply_yaml", { id, yaml, namespace, dryRun }),
  /** JSON merge patch: changes only the fields in it, and null removes one. */
  patch: (id: string, res: ResourceRef, namespace: string | null | undefined, name: string, patch: object) => call<KObject>("res_patch", { id, res, namespace, name, patch }),
  remove: (id: string, res: ResourceRef, namespace: string | null | undefined, name: string, force = false) =>
    call<void>("res_delete", { id, res, namespace, name, force }),
  scale: (id: string, res: ResourceRef, namespace: string, name: string, replicas: number) =>
    call<void>("res_scale", { id, res, namespace, name, replicas }),
  restart: (id: string, res: ResourceRef, namespace: string, name: string) => call<void>("res_restart", { id, res, namespace, name }),
  events: (id: string, namespace: string | null | undefined, uid: string) => call<KObject[]>("res_events", { id, namespace, uid }),
  cordon: (id: string, node: string, unschedulable: boolean) => call<void>("node_cordon", { id, node, unschedulable }),
  drain: (id: string, node: string) => call<{ evicted: string[]; skipped: string[]; failed: string[] }>("node_drain", { id, node }),
  triggerCronJob: (id: string, namespace: string, name: string) => call<string>("cronjob_trigger", { id, namespace, name }),

  watchStart: (id: string, res: ResourceRef, namespace?: string | null) => call<string>("watch_start", { id, res, namespace }),
  watchStop: (watchId: string) => call<void>("watch_stop", { watchId }),

  logsStart: (id: string, namespace: string, pod: string, opts: LogOptions) => call<string>("logs_start", { id, namespace, pod, opts }),
  logsStop: (logId: string) => call<void>("logs_stop", { logId }),
  logsSave: (id: string, namespace: string, pod: string, opts: LogOptions, path: string) =>
    call<void>("logs_save", { id, namespace, pod, opts, path }),

  workloadLogsStart: (id: string, workload: WorkloadRef, opts: LogOptions) => call<string>("workload_logs_start", { id, workload, opts }),
  workloadLogsFetch: (id: string, workload: WorkloadRef, opts: LogOptions) => call<string>("workload_logs_fetch", { id, workload, opts }),
  workloadLogsSave: (id: string, workload: WorkloadRef, opts: LogOptions, path: string) => call<void>("workload_logs_save", { id, workload, opts, path }),

  filesList: (id: string, target: FileTarget) => call<{ path: string; entries: FileEntry[] }>("files_list", { id, target }),
  filesAddHelper: (id: string, target: FileTarget) => call<string>("files_add_helper", { id, target }),
  filesDownload: (id: string, target: FileTarget, local: string, dir: boolean) => call<string>("files_download", { id, target, local, dir }),
  filesUpload: (id: string, target: FileTarget, local: string) => call<string>("files_upload", { id, target, local }),
  filesCancel: (transferId: string) => call<void>("files_cancel", { transferId }),

  windowOpen: (context?: string | null, view?: string | null) => call<string>("window_open", { context, view }),
  windowList: () => call<string[]>("window_list"),
  windowClose: (label: string) => call<void>("window_close", { label }),

  termPod: (id: string, namespace: string, pod: string, container?: string | null, command?: string[] | null) =>
    call<string>("term_pod", { id, namespace, pod, container, command }),
  termNode: (id: string, node: string) => call<string>("term_node", { id, node }),
  termLocal: (id?: string | null, namespace?: string | null) => call<string>("term_local", { id, namespace }),
  termWrite: (termId: string, data: string) => call<void>("term_write", { termId, data }),
  termResize: (termId: string, cols: number, rows: number) => call<void>("term_resize", { termId, cols, rows }),
  termClose: (termId: string) => call<void>("term_close", { termId }),

  pfStart: (id: string, namespace: string, kind: string, name: string, port: number, localPort?: number | null) =>
    call<ForwardInfo>("pf_start", { id, namespace, kind, name, port, localPort }),
  pfStop: (forwardId: string) => call<void>("pf_stop", { forwardId }),
  pfList: () => call<ForwardInfo[]>("pf_list"),

  helmList: (id: string, namespace?: string | null) => call<any[]>("helm_list", { id, namespace }),
  helmStatus: (id: string, namespace: string, release: string) => call<any>("helm_status", { id, namespace, release }),
  helmValues: (id: string, namespace: string, release: string, all: boolean) => call<string>("helm_values", { id, namespace, release, all }),
  helmManifest: (id: string, namespace: string, release: string, revision?: number) => call<string>("helm_manifest", { id, namespace, release, revision }),
  helmHistory: (id: string, namespace: string, release: string) => call<any[]>("helm_history", { id, namespace, release }),
  helmRollback: (id: string, namespace: string, release: string, revision: number) =>
    call<string>("helm_rollback", { id, namespace, release, revision }),
  helmUninstall: (id: string, namespace: string, release: string) => call<string>("helm_uninstall", { id, namespace, release }),
  helmUpgradeInstall: (id: string, a: { namespace: string; release: string; chart: string; version?: string; values: string; createNamespace: boolean }) =>
    call<string>("helm_upgrade_install", { id, ...a }),
  helmRepos: (id: string) => call<{ name: string; url: string }[]>("helm_repos", { id }),
  helmRepoAdd: (id: string, name: string, url: string) => call<string>("helm_repo_add", { id, name, url }),
  helmSearch: (id: string, query: string) => call<{ name: string; version: string; app_version: string; description: string }[]>("helm_search", { id, query }),
  helmShowValues: (id: string, chart: string, version?: string) => call<string>("helm_show_values", { id, chart, version }),

  ssoStatus: () => call<SsoStatus[]>("sso_status"),
  ssoLogin: (profileId: string) => call<SsoStatus>("sso_login", { profileId }),
  ssoCancel: (profileId: string) => call<void>("sso_cancel", { profileId }),
  ssoLogout: (profileId: string) => call<SsoStatus>("sso_logout", { profileId }),
  ssoProfileSave: (profile: SsoProfile) => call<SsoProfile>("sso_profile_save", { profile }),
  ssoProfileDelete: (profileId: string) => call<Settings>("sso_profile_delete", { profileId }),
  ssoTest: (profile: SsoProfile) =>
    call<{ issuer: string; authorizationEndpoint: string; tokenEndpoint: string; endSessionEndpoint: string | null; pkceS256: boolean }>("sso_test", { profile }),
  ssoImportKubelogin: (contextId: string) => call<SsoProfile>("sso_import_kubelogin", { contextId }),
  ssoKubeloginSnippet: (profileId: string) => call<string>("sso_kubelogin_snippet", { profileId }),
};

export type WatchMsg =
  | { type: "resetChunk"; id: string; first: boolean; items: KObject[] }
  | { type: "resetDone"; id: string }
  | { type: "batch"; id: string; upserts: KObject[]; deletes: KObject[] }
  | { type: "error"; id: string; message: string; code: string };

export const watchChannel = channel<WatchMsg>("lumen://watch");
export const logsChannel = channel<LogMsg>("lumen://logs");
export const termChannel = channel<{ id: string; data: string }>("lumen://term");
export const termExitChannel = channel<{ id: string; message: string | null }>("lumen://term-exit");

export const transferChannel = channel<{ id: string; bytes: number; done: boolean; error: string | null }>("lumen://transfer");

/** A login program started or stopped asking something. */
export function onPrompt(h: (m: PromptMsg) => void) {
  return listen<PromptMsg>("lumen://prompt", (e) => h(e.payload));
}
/** Another window changed the preferences or the clusters. */
export function onSettings(h: () => void) {
  return listen("lumen://settings", () => h());
}
/** Another window disconnected a cluster. */
export function onDisconnected(h: (id: string) => void) {
  return listen<string>("lumen://disconnected", (e) => h(e.payload));
}

export function onSso(h: (s: SsoStatus) => void) {
  return listen<SsoStatus>("lumen://sso", (e) => h(e.payload));
}
