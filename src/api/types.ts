export type AuthKind =
  | { type: "exec"; command: string; plugin: string; kubelogin: KubeloginOidc | null }
  | { type: "oidcAuthProvider"; issuerUrl: string | null; clientId: string | null }
  | { type: "authProvider"; name: string }
  | { type: "token" }
  | { type: "tokenFile" }
  | { type: "clientCertificate" }
  | { type: "basic" }
  | { type: "none" };

export interface KubeloginOidc {
  issuerUrl: string;
  clientId: string;
  clientSecret: string | null;
  extraScopes: string[];
  listenPort: number | null;
}

export interface ContextInfo {
  id: string;
  name: string;
  file: string;
  cluster: string;
  server: string | null;
  user: string | null;
  namespace: string | null;
  auth: AuthKind;
  error: string | null;
  alias: string | null;
  color: string | null;
  pinned: boolean;
  ssoProfile: string | null;
  isCurrent: boolean;
}

export interface ClusterStatus {
  id: string;
  status: "connected" | "auth_failed" | "sso_login_required" | "offline" | "blocked" | "connecting";
  version: string | null;
  platform: string | null;
  message: string | null;
  defaultNamespace: string | null;
}

export interface SsoProfile {
  id: string;
  name: string;
  issuerUrl: string;
  clientId: string;
  clientSecret: string | null;
  scopes: string[];
  redirectPort: number;
  caFile: string | null;
  useIdToken: boolean;
  extraAuthParams: Record<string, string>;
}

export interface Claims {
  sub: string;
  iss: string;
  exp: number;
  name?: string | null;
  email?: string | null;
  preferred_username?: string | null;
  groups?: string[] | null;
}

export interface SsoStatus {
  profileId: string;
  loggedIn: boolean;
  loggingIn: boolean;
  user: Claims | null;
  expiresAt: number | null;
  refreshExpiresAt: number | null;
  error: string | null;
  loginUrl: string | null;
}

export interface Settings {
  kubeconfigPaths: string[];
  ssoProfiles: SsoProfile[];
  contextSso: Record<string, string>;
  requireSsoProfile: string | null;
  pinnedContexts: string[];
  contextAlias: Record<string, string>;
  contextColor: Record<string, string>;
  theme: "dark" | "light" | string;
  nodeShellImage: string;
  terminalFontSize: number;
  logTailLines: number;
  kubectlPath: string | null;
  helmPath: string | null;
  /** cluster -> pods and workloads in the pod monitor, as "Kind/namespace/name". */
  watchedPods: Record<string, string[]>;
  /** Closing the window keeps Lumen running in the system tray. */
  closeToTray: boolean;
  /** list (pods, deployments...) -> keys of the hidden columns. */
  hiddenColumns: Record<string, string[]>;
  /** cluster -> SSH server the connection goes through. */
  contextSsh: Record<string, SshBastion>;
  /** Clusters whose login plugin asks questions, shown in a window. */
  promptLogin: string[];
  /** cluster -> Prometheus with the CPU and memory history. */
  contextMetrics: Record<string, MetricsSource>;
  /** cluster -> prices of the costs page. */
  contextPrices: Record<string, CostPrices>;
  /** Image of the temporary container that opens the files of pods without a shell. */
  debugImage: string;
}

/** Per month: a core, a GiB of memory and a GiB of disk. */
export interface CostPrices {
  currency: string;
  cpu: number;
  memory: number;
  storage: number;
}

export interface SshBastion {
  host: string;
  port: number | null;
  identityFile: string | null;
}

export interface MetricsSource {
  /** An address, or a Service of the cluster as "namespace/name:port". */
  url: string;
  username: string | null;
  password: string | null;
  token: string | null;
  headers: Record<string, string>;
  /** Labels that pick this cluster in a shared server: cluster="prod". */
  filter: string;
  caFile: string | null;
}

export type HistoryTarget =
  | { type: "pod"; namespace: string; name: string }
  | { type: "workload"; namespace: string; kind: string; name: string }
  | { type: "node"; name: string }
  | { type: "cluster" };

export interface HistorySeries {
  name: string;
  samples: { t: number; cpu: number; memory: number }[];
}

export interface WorkloadRef {
  namespace: string;
  kind: string;
  name: string;
}

export interface LogMsg {
  id: string;
  lines: string[];
  done: boolean;
  error: string | null;
  /** Only for workloads: the source and the time of each line. */
  origin?: { from: number[]; at: number[]; sources: string[]; live: number };
}

export interface FileTarget {
  namespace: string;
  pod: string;
  container: string;
  /** Temporary container used to reach the files, when the container has no shell. */
  helper: string | null;
  path: string;
}

export interface FileEntry {
  name: string;
  kind: "dir" | "file" | "link" | "other";
  size: number;
  modified: number;
  mode: string;
  owner: string;
  link: string | null;
}

export interface PromptMsg {
  id: string;
  context: string;
  kind: "login" | "ssh";
  title: string;
  open: boolean;
}

export interface ResourceRef {
  group: string;
  version: string;
  kind: string;
  plural: string;
  namespaced: boolean;
}

export interface DiscoveredResource extends ResourceRef {
  verbs: string[];
}

export interface KObject {
  apiVersion?: string;
  kind?: string;
  metadata: {
    name: string;
    namespace?: string;
    uid: string;
    creationTimestamp?: string;
    deletionTimestamp?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
    ownerReferences?: { kind: string; name: string; uid: string; controller?: boolean }[];
    resourceVersion?: string;
    generation?: number;
  };
  spec?: any;
  status?: any;
  data?: Record<string, string>;
  [k: string]: any;
}

export interface Usage {
  cpu: number;
  memory: number;
}

export interface Overview {
  nodes: number;
  nodesReady: number;
  capacity: Usage;
  allocatable: Usage;
  requests: Usage;
  limits: Usage;
  usage: Usage | null;
  podsCapacity: number;
  pods: number;
  podPhases: Record<string, number>;
  metricsAvailable: boolean;
  metricsError: string | null;
}

export interface ForwardInfo {
  id: string;
  context: string;
  namespace: string;
  kind: string;
  name: string;
  remotePort: number;
  localPort: number;
  url: string;
  connections: number;
  lastError: string | null;
}

export interface ApplyResult {
  kind: string;
  name: string;
  namespace: string | null;
  ok: boolean;
  message: string | null;
  /** Só na simulação: o documento pedido, o recurso de agora e como ele ficaria. */
  doc?: string;
  before?: string;
  after?: string;
}

export interface AppInfo {
  version: string;
  configDir: string;
  kubeconfigFiles: string[];
  kubectl: string | null;
  helm: string | null;
  kubelogin: string | null;
  platform: string;
}

export interface AppErr {
  code: string;
  message: string;
}

export interface LogOptions {
  container?: string | null;
  tailLines?: number | null;
  previous: boolean;
  timestamps: boolean;
  sinceSeconds?: number | null;
  follow: boolean;
}
