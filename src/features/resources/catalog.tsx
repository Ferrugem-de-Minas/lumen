import { tr } from "../../lib/i18n";
import type { ReactNode } from "react";
import type { KObject, ResourceRef, Usage } from "../../api/types";
import { age, bytes, cores, cpuCores, memBytes } from "../../lib/format";
import { type Tone, nodeRoles, nodeStatus, podReady, podRestarts, podStatus, workloadReady } from "../../lib/status";
import { Badge } from "../../components/ui";

export interface RowCtx {
  podMetrics?: Record<string, Usage>;
  nodeMetrics?: Record<string, Usage>;
}

export interface Column {
  key: string;
  title: string;
  width?: string;
  align?: "right";
  render: (o: KObject, ctx: RowCtx) => ReactNode;
  sort?: (o: KObject, ctx: RowCtx) => string | number;
  /** Starts hidden; it can be shown in the column menu. */
  hidden?: boolean;
}

export interface ResourceDef {
  id: string;
  title: string;
  ref: ResourceRef;
  columns: Column[];
  /** Status shown as quick filters above the list. */
  facet?: (o: KObject) => { text: string; tone: Tone };
}

const core = (kind: string, plural: string, namespaced = true): ResourceRef => ({ group: "", version: "v1", kind, plural, namespaced });
const g = (group: string, version: string, kind: string, plural: string, namespaced = true): ResourceRef => ({ group, version, kind, plural, namespaced });

const ageCol: Column = {
  key: "age",
  title: tr("Idade", "Age"),
  width: "80px",
  align: "right",
  render: (o) => <span className="mono dim">{age(o.metadata.creationTimestamp)}</span>,
  sort: (o) => -new Date(o.metadata.creationTimestamp ?? 0).getTime(),
};
const nsCol: Column = {
  key: "namespace",
  title: "Namespace",
  width: "150px",
  render: (o) => <span className="dim">{o.metadata.namespace}</span>,
  sort: (o) => o.metadata.namespace ?? "",
};
const text = (key: string, title: string, f: (o: KObject) => any, width?: string): Column => ({
  key,
  title,
  width,
  render: (o) => {
    const v = f(o);
    return v == null || v === "" ? <span className="dim">—</span> : <span>{String(v)}</span>;
  },
  sort: (o) => {
    const v = f(o);
    return typeof v === "number" ? v : String(v ?? "");
  },
});

export const RESOURCES: Record<string, ResourceDef> = {
  nodes: {
    id: "nodes",
    title: tr("Nós", "Nodes"),
    ref: core("Node", "nodes", false),
    facet: nodeStatus,
    columns: [
      { key: "status", title: "Status", width: "140px", render: (o) => <Badge tone={nodeStatus(o).tone}>{nodeStatus(o).text}</Badge>, sort: (o) => nodeStatus(o).text },
      text("roles", tr("Papéis", "Roles"), nodeRoles, "120px"),
      {
        key: "cpu", title: "CPU", width: "140px",
        render: (o, c) => <UsageBar used={c.nodeMetrics?.[o.metadata.name]?.cpu} total={cpuCores(o.status?.allocatable?.cpu)} fmt={cores} />,
        sort: (o, c) => c.nodeMetrics?.[o.metadata.name]?.cpu ?? 0,
      },
      {
        key: "mem", title: tr("Memória", "Memory"), width: "140px",
        render: (o, c) => <UsageBar used={c.nodeMetrics?.[o.metadata.name]?.memory} total={memBytes(o.status?.allocatable?.memory)} fmt={(n) => bytes(n, 0)} />,
        sort: (o, c) => c.nodeMetrics?.[o.metadata.name]?.memory ?? 0,
      },
      text("version", tr("Versão", "Version"), (o) => o.status?.nodeInfo?.kubeletVersion, "100px"),
      { key: "taints", title: "Taints", width: "70px", align: "right", render: (o) => <span className="mono">{o.spec?.taints?.length ?? 0}</span>, sort: (o) => o.spec?.taints?.length ?? 0 },
      ageCol,
    ],
  },
  namespaces: {
    id: "namespaces",
    title: "Namespaces",
    ref: core("Namespace", "namespaces", false),
    columns: [
      { key: "phase", title: "Status", width: "120px", render: (o) => <Badge tone={o.status?.phase === "Active" ? "ok" : "warn"}>{o.status?.phase}</Badge> },
      { key: "labels", title: "Labels", render: (o) => <Labels labels={o.metadata.labels} max={3} /> },
      ageCol,
    ],
  },
  events: {
    id: "events",
    title: tr("Eventos", "Events"),
    ref: core("Event", "events"),
    facet: (o) => ({ text: o.type ?? "Normal", tone: o.type === "Warning" ? "warn" : "muted" }),
    columns: [
      { key: "type", title: tr("Tipo", "Type"), width: "90px", render: (o) => <Badge tone={o.type === "Warning" ? "warn" : "muted"}>{o.type}</Badge>, sort: (o) => o.type },
      nsCol,
      text("reason", tr("Motivo", "Reason"), (o) => o.reason, "150px"),
      { key: "object", title: tr("Objeto", "Object"), width: "220px", render: (o) => <span className="mono">{o.involvedObject?.kind}/{o.involvedObject?.name}</span> },
      { key: "message", title: tr("Mensagem", "Message"), render: (o) => <span className="clip" title={o.message}>{o.message}</span> },
      text("count", tr("Qtd", "Count"), (o) => o.count ?? o.series?.count ?? 1, "60px"),
      {
        key: "last", title: tr("Último", "Last seen"), width: "80px", align: "right",
        render: (o) => <span className="mono dim">{age(o.lastTimestamp ?? o.eventTime ?? o.metadata.creationTimestamp)}</span>,
        sort: (o) => -new Date(o.lastTimestamp ?? o.eventTime ?? o.metadata.creationTimestamp ?? 0).getTime(),
      },
    ],
  },
  pods: {
    id: "pods",
    title: "Pods",
    ref: core("Pod", "pods"),
    facet: podStatus,
    columns: [
      nsCol,
      { key: "status", title: "Status", width: "150px", render: (o) => { const s = podStatus(o); return <Badge tone={s.tone}>{s.text}</Badge>; }, sort: (o) => podStatus(o).text },
      { key: "containers", title: "Containers", width: "100px", render: (o) => <ContainerDots pod={o} /> },
      text("ready", tr("Prontos", "Ready"), podReady, "70px"),
      { key: "restarts", title: tr("Reinícios", "Restarts"), width: "80px", align: "right", render: (o) => { const r = podRestarts(o); return <span className={`mono ${r > 0 ? "warn-text" : "dim"}`}>{r}</span>; }, sort: podRestarts },
      {
        key: "cpu", title: "CPU", width: "80px", align: "right",
        render: (o, c) => <span className="mono">{cores(c.podMetrics?.[`${o.metadata.namespace}/${o.metadata.name}`]?.cpu)}</span>,
        sort: (o, c) => c.podMetrics?.[`${o.metadata.namespace}/${o.metadata.name}`]?.cpu ?? 0,
      },
      {
        key: "mem", title: tr("Memória", "Memory"), width: "90px", align: "right",
        render: (o, c) => <span className="mono">{bytes(c.podMetrics?.[`${o.metadata.namespace}/${o.metadata.name}`]?.memory, 0)}</span>,
        sort: (o, c) => c.podMetrics?.[`${o.metadata.namespace}/${o.metadata.name}`]?.memory ?? 0,
      },
      { ...ownerCol(), title: tr("Controlado por", "Controlled by"), width: "180px" },
      text("node", tr("Nó", "Node"), (o) => o.spec?.nodeName, "160px"),
      { ...text("qos", "QoS", (o) => o.status?.qosClass, "100px"), hidden: true },
      ageCol,
    ],
  },
  deployments: {
    id: "deployments",
    title: "Deployments",
    ref: g("apps", "v1", "Deployment", "deployments"),
    columns: [nsCol, readyCol(), text("uptodate", tr("Atualizados", "Up to date"), (o) => o.status?.updatedReplicas ?? 0, "100px"), text("available", tr("Disponíveis", "Available"), (o) => o.status?.availableReplicas ?? 0, "100px"), conditionsCol(), ageCol],
  },
  statefulsets: { id: "statefulsets", title: "StatefulSets", ref: g("apps", "v1", "StatefulSet", "statefulsets"), columns: [nsCol, readyCol(), text("svc", "Service", (o) => o.spec?.serviceName, "160px"), ageCol] },
  daemonsets: {
    id: "daemonsets",
    title: "DaemonSets",
    ref: g("apps", "v1", "DaemonSet", "daemonsets"),
    columns: [nsCol, readyCol(), text("desired", tr("Desejados", "Desired"), (o) => o.status?.desiredNumberScheduled, "90px"), text("nodesel", "Node selector", (o) => Object.entries(o.spec?.template?.spec?.nodeSelector ?? {}).map(([k, v]) => `${k}=${v}`).join(", ")), ageCol],
  },
  replicasets: { id: "replicasets", title: "ReplicaSets", ref: g("apps", "v1", "ReplicaSet", "replicasets"), columns: [nsCol, readyCol(), ownerCol(), ageCol] },
  jobs: {
    id: "jobs",
    title: "Jobs",
    ref: g("batch", "v1", "Job", "jobs"),
    columns: [nsCol, readyCol("Status"), text("completions", tr("Conclusões", "Completions"), (o) => `${o.status?.succeeded ?? 0}/${o.spec?.completions ?? 1}`, "100px"), text("duration", tr("Duração", "Duration"), (o) => jobDuration(o), "90px"), ageCol],
  },
  cronjobs: {
    id: "cronjobs",
    title: "CronJobs",
    ref: g("batch", "v1", "CronJob", "cronjobs"),
    columns: [
      nsCol,
      { key: "schedule", title: tr("Agenda", "Schedule"), width: "140px", render: (o) => <span className="mono">{o.spec?.schedule}</span> },
      { key: "suspend", title: tr("Suspenso", "Suspended"), width: "90px", render: (o) => (o.spec?.suspend ? <Badge tone="warn">{tr("sim", "yes")}</Badge> : <span className="dim">{tr("não", "no")}</span>) },
      text("active", tr("Ativos", "Active"), (o) => o.status?.active?.length ?? 0, "70px"),
      { key: "last", title: tr("Última execução", "Last run"), width: "130px", render: (o) => <span className="mono dim">{o.status?.lastScheduleTime ? age(o.status.lastScheduleTime) : "—"}</span> },
      ageCol,
    ],
  },
  configmaps: { id: "configmaps", title: "ConfigMaps", ref: core("ConfigMap", "configmaps"), columns: [nsCol, { key: "keys", title: tr("Chaves", "Keys"), render: (o) => <span className="dim clip">{Object.keys(o.data ?? {}).join(", ")}</span> }, ageCol] },
  secrets: {
    id: "secrets",
    title: "Secrets",
    ref: core("Secret", "secrets"),
    columns: [nsCol, text("type", tr("Tipo", "Type"), (o) => o.type, "260px"), text("keys", tr("Chaves", "Keys"), (o) => Object.keys(o.data ?? {}).length, "70px"), ageCol],
  },
  resourcequotas: { id: "resourcequotas", title: "Resource Quotas", ref: core("ResourceQuota", "resourcequotas"), columns: [nsCol, ageCol] },
  limitranges: { id: "limitranges", title: "Limit Ranges", ref: core("LimitRange", "limitranges"), columns: [nsCol, ageCol] },
  hpa: {
    id: "hpa",
    title: "HPA",
    ref: g("autoscaling", "v2", "HorizontalPodAutoscaler", "horizontalpodautoscalers"),
    columns: [
      nsCol,
      text("target", tr("Alvo", "Target"), (o) => `${o.spec?.scaleTargetRef?.kind}/${o.spec?.scaleTargetRef?.name}`, "200px"),
      text("minmax", tr("Mín/Máx", "Min/Max"), (o) => `${o.spec?.minReplicas ?? 1}/${o.spec?.maxReplicas}`, "90px"),
      text("current", tr("Réplicas", "Replicas"), (o) => o.status?.currentReplicas, "80px"),
      ageCol,
    ],
  },
  pdb: {
    id: "pdb",
    title: "Pod Disruption Budgets",
    ref: g("policy", "v1", "PodDisruptionBudget", "poddisruptionbudgets"),
    columns: [nsCol, text("min", tr("Mín. disponível", "Min. available"), (o) => o.spec?.minAvailable, "120px"), text("max", tr("Máx. indisponível", "Max. unavailable"), (o) => o.spec?.maxUnavailable, "130px"), text("allowed", tr("Interrupções permitidas", "Allowed disruptions"), (o) => o.status?.disruptionsAllowed, "170px"), ageCol],
  },
  priorityclasses: { id: "priorityclasses", title: "Priority Classes", ref: g("scheduling.k8s.io", "v1", "PriorityClass", "priorityclasses", false), columns: [text("value", tr("Valor", "Value"), (o) => o.value, "120px"), text("default", tr("Padrão", "Default"), (o) => (o.globalDefault ? "sim" : tr("não", "no")), "80px"), ageCol] },
  services: {
    id: "services",
    title: "Services",
    ref: core("Service", "services"),
    columns: [
      nsCol,
      text("type", tr("Tipo", "Type"), (o) => o.spec?.type, "110px"),
      { key: "clusterip", title: "Cluster IP", width: "130px", render: (o) => <span className="mono">{o.spec?.clusterIP}</span> },
      { key: "ports", title: tr("Portas", "Ports"), render: (o) => <span className="mono clip">{(o.spec?.ports ?? []).map((p: any) => `${p.port}${p.nodePort ? `:${p.nodePort}` : ""}/${p.protocol ?? "TCP"}`).join(", ")}</span> },
      { key: "external", title: tr("Externo", "External"), width: "150px", render: (o) => <span className="mono dim">{(o.status?.loadBalancer?.ingress ?? []).map((i: any) => i.ip ?? i.hostname).join(", ") || "—"}</span> },
      ageCol,
    ],
  },
  endpointslices: { id: "endpointslices", title: "Endpoint Slices", ref: g("discovery.k8s.io", "v1", "EndpointSlice", "endpointslices"), columns: [nsCol, text("eps", "Endpoints", (o) => (o.endpoints ?? []).length, "90px"), text("ports", tr("Portas", "Ports"), (o) => (o.ports ?? []).map((p: any) => p.port).join(", ")), ageCol] },
  ingresses: {
    id: "ingresses",
    title: "Ingresses",
    ref: g("networking.k8s.io", "v1", "Ingress", "ingresses"),
    columns: [nsCol, text("class", tr("Classe", "Class"), (o) => o.spec?.ingressClassName, "120px"), { key: "hosts", title: "Hosts", render: (o) => <span className="mono clip">{(o.spec?.rules ?? []).map((r: any) => r.host ?? "*").join(", ")}</span> }, ageCol],
  },
  ingressclasses: { id: "ingressclasses", title: "Ingress Classes", ref: g("networking.k8s.io", "v1", "IngressClass", "ingressclasses", false), columns: [text("controller", "Controller", (o) => o.spec?.controller), ageCol] },
  networkpolicies: { id: "networkpolicies", title: "Network Policies", ref: g("networking.k8s.io", "v1", "NetworkPolicy", "networkpolicies"), columns: [nsCol, text("types", tr("Tipos", "Types"), (o) => (o.spec?.policyTypes ?? []).join(", "), "160px"), ageCol] },
  pvc: {
    id: "pvc",
    title: "Persistent Volume Claims",
    ref: core("PersistentVolumeClaim", "persistentvolumeclaims"),
    columns: [nsCol, { key: "status", title: "Status", width: "100px", render: (o) => <Badge tone={o.status?.phase === "Bound" ? "ok" : "warn"}>{o.status?.phase}</Badge> }, text("size", tr("Tamanho", "Size"), (o) => o.status?.capacity?.storage ?? o.spec?.resources?.requests?.storage, "100px"), text("sc", "Storage class", (o) => o.spec?.storageClassName, "150px"), text("volume", "Volume", (o) => o.spec?.volumeName), ageCol],
  },
  pv: {
    id: "pv",
    title: "Persistent Volumes",
    ref: core("PersistentVolume", "persistentvolumes", false),
    columns: [{ key: "status", title: "Status", width: "100px", render: (o) => <Badge tone={o.status?.phase === "Bound" ? "ok" : "muted"}>{o.status?.phase}</Badge> }, text("size", tr("Tamanho", "Size"), (o) => o.spec?.capacity?.storage, "100px"), text("sc", "Storage class", (o) => o.spec?.storageClassName, "150px"), text("claim", "Claim", (o) => (o.spec?.claimRef ? `${o.spec.claimRef.namespace}/${o.spec.claimRef.name}` : "")), ageCol],
  },
  storageclasses: { id: "storageclasses", title: "Storage Classes", ref: g("storage.k8s.io", "v1", "StorageClass", "storageclasses", false), columns: [text("prov", "Provisioner", (o) => o.provisioner), text("reclaim", "Reclaim", (o) => o.reclaimPolicy, "100px"), text("default", tr("Padrão", "Default"), (o) => (o.metadata.annotations?.["storageclass.kubernetes.io/is-default-class"] === "true" ? "sim" : ""), "80px"), ageCol] },
  serviceaccounts: { id: "serviceaccounts", title: "Service Accounts", ref: core("ServiceAccount", "serviceaccounts"), columns: [nsCol, ageCol] },
  roles: { id: "roles", title: "Roles", ref: g("rbac.authorization.k8s.io", "v1", "Role", "roles"), columns: [nsCol, text("rules", tr("Regras", "Rules"), (o) => (o.rules ?? []).length, "80px"), ageCol] },
  rolebindings: { id: "rolebindings", title: "Role Bindings", ref: g("rbac.authorization.k8s.io", "v1", "RoleBinding", "rolebindings"), columns: [nsCol, text("role", "Role", (o) => `${o.roleRef?.kind}/${o.roleRef?.name}`, "220px"), text("subjects", tr("Sujeitos", "Subjects"), (o) => (o.subjects ?? []).map((s: any) => s.name).join(", ")), ageCol] },
  clusterroles: { id: "clusterroles", title: "Cluster Roles", ref: g("rbac.authorization.k8s.io", "v1", "ClusterRole", "clusterroles", false), columns: [text("rules", tr("Regras", "Rules"), (o) => (o.rules ?? []).length, "80px"), ageCol] },
  clusterrolebindings: { id: "clusterrolebindings", title: "Cluster Role Bindings", ref: g("rbac.authorization.k8s.io", "v1", "ClusterRoleBinding", "clusterrolebindings", false), columns: [text("role", "Role", (o) => o.roleRef?.name, "220px"), text("subjects", tr("Sujeitos", "Subjects"), (o) => (o.subjects ?? []).map((s: any) => `${s.kind}:${s.name}`).join(", ")), ageCol] },
  crds: {
    id: "crds",
    title: tr("Definições (CRDs)", "Definitions (CRDs)"),
    ref: g("apiextensions.k8s.io", "v1", "CustomResourceDefinition", "customresourcedefinitions", false),
    columns: [text("group", tr("Grupo", "Group"), (o) => o.spec?.group, "220px"), text("version", tr("Versão", "Version"), (o) => (o.spec?.versions ?? []).find((v: any) => v.storage)?.name, "90px"), text("scope", tr("Escopo", "Scope"), (o) => o.spec?.scope, "110px"), ageCol],
  },
};

function readyCol(title = tr("Prontos", "Ready")): Column {
  return { key: "ready", title, width: "100px", render: (o) => { const r = workloadReady(o); return <Badge tone={r.tone}>{r.text}</Badge>; }, sort: (o) => workloadReady(o).text };
}
function ownerCol(): Column {
  return text("owner", tr("Dono", "Owner"), (o) => (o.metadata.ownerReferences ?? []).map((r) => `${r.kind}/${r.name}`).join(", "), "220px");
}
function conditionsCol(): Column {
  return {
    key: "conditions",
    title: tr("Condições", "Conditions"),
    width: "200px",
    render: (o) => (
      <span className="row gap4">
        {(o.status?.conditions ?? []).filter((c: any) => c.status === "True").map((c: any) => (
          <Badge key={c.type} tone={c.type === "ReplicaFailure" ? "bad" : "muted"}>{c.type}</Badge>
        ))}
      </span>
    ),
  };
}
function jobDuration(o: KObject) {
  const s = o.status?.startTime;
  if (!s) return "";
  const e = o.status?.completionTime ? new Date(o.status.completionTime).getTime() : Date.now();
  const secs = Math.round((e - new Date(s).getTime()) / 1000);
  return secs < 120 ? `${secs}s` : `${Math.round(secs / 60)}m`;
}

export function ContainerDots({ pod }: { pod: KObject }) {
  const all = [...(pod.status?.initContainerStatuses ?? []).map((c: any) => ({ ...c, init: true })), ...(pod.status?.containerStatuses ?? [])];
  if (!all.length) return <span className="dim">—</span>;
  return (
    <span className="dots">
      {all.map((c: any) => {
        const tone = c.state?.running ? (c.ready ? "ok" : "warn") : c.state?.terminated ? (c.state.terminated.exitCode === 0 ? "muted" : "bad") : c.state?.waiting ? "bad" : "muted";
        return <i key={c.name + (c.init ? "-i" : "")} className={`dot ${tone} ${c.init ? "init" : ""}`} title={`${c.init ? "init: " : ""}${c.name}`} />;
      })}
    </span>
  );
}

export function Labels({ labels, max = 99 }: { labels?: Record<string, string>; max?: number }) {
  const entries = Object.entries(labels ?? {});
  return (
    <span className="labels">
      {entries.slice(0, max).map(([k, v]) => (
        <span className="label" key={k} title={`${k}=${v}`}>{k.replace(/^.*\//, "")}={v}</span>
      ))}
      {entries.length > max && <span className="dim">+{entries.length - max}</span>}
    </span>
  );
}

export function UsageBar({ used, total, fmt }: { used?: number; total: number; fmt: (n: number) => string }) {
  if (used == null) return <span className="dim">—</span>;
  const p = total ? Math.min(100, (used / total) * 100) : 0;
  const tone = p > 90 ? "bad" : p > 70 ? "warn" : "ok";
  return (
    <span className="usage" title={tr(`${fmt(used)} de ${fmt(total)}`, `${fmt(used)} of ${fmt(total)}`)}>
      <span className="usage-track"><span className={`usage-fill ${tone}`} style={{ width: `${p}%` }} /></span>
      <span className="mono small">{Math.round(p)}%</span>
    </span>
  );
}

export interface NavGroup {
  title: string;
  items: { id: string; title: string }[];
}

export const NAV: NavGroup[] = [
  { title: "Cluster", items: [{ id: "overview", title: tr("Visão geral", "Overview") }, { id: "pod-monitor", title: tr("Monitor de pods", "Pod monitor") }, { id: "costs", title: tr("Custos", "Costs") }, { id: "nodes", title: tr("Nós", "Nodes") }, { id: "namespaces", title: "Namespaces" }, { id: "events", title: tr("Eventos", "Events") }] },
  { title: "Workloads", items: ["pods", "deployments", "statefulsets", "daemonsets", "replicasets", "jobs", "cronjobs"].map((id) => ({ id, title: RESOURCES[id].title })) },
  { title: tr("Configuração", "Configuration"), items: ["configmaps", "secrets", "resourcequotas", "limitranges", "hpa", "pdb", "priorityclasses"].map((id) => ({ id, title: RESOURCES[id].title })) },
  { title: tr("Rede", "Network"), items: ["services", "endpointslices", "ingresses", "ingressclasses", "networkpolicies"].map((id) => ({ id, title: RESOURCES[id].title })) },
  { title: tr("Armazenamento", "Storage"), items: ["pvc", "pv", "storageclasses"].map((id) => ({ id, title: RESOURCES[id].title })) },
  { title: tr("Controle de acesso", "Access control"), items: ["serviceaccounts", "roles", "rolebindings", "clusterroles", "clusterrolebindings"].map((id) => ({ id, title: RESOURCES[id].title })) },
  { title: "Helm", items: [{ id: "helm-releases", title: "Releases" }, { id: "helm-charts", title: "Charts" }] },
  { title: "GitOps", items: [{ id: "gitops", title: "Argo CD / Flux" }] },
  { title: tr("Recursos personalizados", "Custom resources"), items: [{ id: "crds", title: tr("Definições (CRDs)", "Definitions (CRDs)") }] },
];

/** Definição genérica para qualquer recurso descoberto (CRDs). */
export function genericDef(ref: ResourceRef, title?: string): ResourceDef {
  return {
    id: `custom:${ref.group}/${ref.version}/${ref.plural}`,
    title: title ?? ref.kind,
    ref,
    columns: ref.namespaced ? [nsCol, ageCol] : [ageCol],
  };
}

export function defForKind(kind: string): ResourceDef | undefined {
  return Object.values(RESOURCES).find((d) => d.ref.kind === kind);
}
