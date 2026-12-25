import type { KObject } from "../api/types";

export type Tone = "ok" | "warn" | "bad" | "muted" | "info";

/**
 * Status do pod como o kubectl/Lens mostram (CrashLoopBackOff, Completed...).
 * Mesma ordem de regras do `getStatusMessage` do Lens (MIT).
 */
export function podStatus(p: KObject): { text: string; tone: Tone } {
  if (p.metadata.deletionTimestamp) return { text: "Terminating", tone: "warn" };
  const st = p.status ?? {};
  const statuses: any[] = [...(st.initContainerStatuses ?? []), ...(st.containerStatuses ?? [])];
  for (const c of st.initContainerStatuses ?? []) {
    const w = c.state?.waiting?.reason;
    const t = c.state?.terminated;
    if (w && w !== "PodInitializing") return { text: `Init:${w}`, tone: "bad" };
    if (t && t.exitCode !== 0) return { text: `Init:${t.reason ?? "Error"}`, tone: "bad" };
  }
  for (const c of st.containerStatuses ?? []) {
    const w = c.state?.waiting?.reason;
    if (w) return { text: w, tone: ["ContainerCreating", "PodInitializing"].includes(w) ? "info" : "bad" };
  }
  for (const c of st.containerStatuses ?? []) {
    const t = c.state?.terminated;
    if (t && st.phase !== "Succeeded") return { text: t.reason ?? "Terminated", tone: t.exitCode === 0 ? "muted" : "bad" };
  }
  if (st.reason === "Evicted") return { text: "Evicted", tone: "bad" };
  const phase = st.phase ?? "Unknown";
  if (phase === "Succeeded") return { text: "Completed", tone: "muted" };
  if (phase === "Running") {
    const notReady = statuses.some((c) => c.ready === false && !c.state?.terminated && (st.containerStatuses ?? []).includes(c));
    return notReady ? { text: "Running", tone: "warn" } : { text: "Running", tone: "ok" };
  }
  if (phase === "Pending") return { text: "Pending", tone: "warn" };
  if (phase === "Failed") return { text: "Failed", tone: "bad" };
  return { text: phase, tone: "muted" };
}

export function podRestarts(p: KObject): number {
  return (p.status?.containerStatuses ?? []).reduce((a: number, c: any) => a + (c.restartCount ?? 0), 0);
}

export function podReady(p: KObject): string {
  const cs = p.status?.containerStatuses ?? [];
  const total = p.spec?.containers?.length ?? cs.length;
  return `${cs.filter((c: any) => c.ready).length}/${total}`;
}

export function conditionTone(c: { type: string; status: string }): Tone {
  const positive = ["Ready", "Available", "Progressing", "Complete", "Initialized", "PodScheduled", "ContainersReady", "Established", "NamesAccepted", "Healthy", "Released", "TestSuccess", "ArtifactInStorage", "SourceVerified"];
  if (positive.includes(c.type)) return c.status === "True" ? "ok" : "bad";
  return c.status === "True" ? "bad" : "ok";
}

export function nodeStatus(n: KObject): { text: string; tone: Tone } {
  const ready = (n.status?.conditions ?? []).find((c: any) => c.type === "Ready");
  const pressures = (n.status?.conditions ?? []).filter((c: any) => c.type !== "Ready" && c.status === "True").map((c: any) => c.type);
  if (!ready || ready.status !== "True") return { text: "NotReady", tone: "bad" };
  if (n.spec?.unschedulable) return { text: "SchedulingDisabled", tone: "warn" };
  if (pressures.length) return { text: pressures.join(", "), tone: "warn" };
  return { text: "Ready", tone: "ok" };
}

export function nodeRoles(n: KObject): string {
  const roles = Object.keys(n.metadata.labels ?? {})
    .filter((l) => l.startsWith("node-role.kubernetes.io/"))
    .map((l) => l.split("/")[1])
    .filter(Boolean);
  return roles.length ? roles.join(", ") : "worker";
}

export function workloadReady(o: KObject): { text: string; tone: Tone } {
  const s = o.status ?? {};
  switch (o.kind) {
    case "Deployment":
    case "StatefulSet":
    case "ReplicaSet": {
      const want = o.spec?.replicas ?? 0;
      const ready = s.readyReplicas ?? 0;
      return { text: `${ready}/${want}`, tone: want === 0 ? "muted" : ready >= want ? "ok" : ready > 0 ? "warn" : "bad" };
    }
    case "DaemonSet": {
      const want = s.desiredNumberScheduled ?? 0;
      const ready = s.numberReady ?? 0;
      return { text: `${ready}/${want}`, tone: ready >= want ? "ok" : "warn" };
    }
    case "Job": {
      const c = (s.conditions ?? []).find((c: any) => c.status === "True");
      if (c?.type === "Complete") return { text: "Complete", tone: "ok" };
      if (c?.type === "Failed") return { text: "Failed", tone: "bad" };
      return { text: s.active ? "Running" : "Pending", tone: "info" };
    }
    default:
      return { text: "—", tone: "muted" };
  }
}

export function eventTone(e: KObject): Tone {
  return e.type === "Warning" ? "warn" : "muted";
}
