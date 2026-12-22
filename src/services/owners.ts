import { api } from "../api";
import { RESOURCES } from "../features/resources/catalog";
import type { KObject, WorkloadRef } from "../api/types";
import { LOG_KINDS } from "./dock";

/** The workload that created a pod: the Deployment, and not its ReplicaSet. */
export async function ownerOf(ctx: string, pod: KObject): Promise<WorkloadRef | null> {
  const namespace = pod.metadata.namespace!;
  const own = pod.metadata.ownerReferences?.find((o) => LOG_KINDS.includes(o.kind));
  if (!own) return null;
  if (own.kind === "ReplicaSet") {
    const rs = await api.get(ctx, RESOURCES.replicasets.ref, namespace, own.name).catch(() => null);
    const up = rs?.metadata.ownerReferences?.find((o) => o.kind === "Deployment");
    if (up) return { namespace, kind: up.kind, name: up.name };
  }
  return { namespace, kind: own.kind, name: own.name };
}
