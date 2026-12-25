import { api } from "../api";
import { argoSyncPatch, canPause, fluxSyncPatch, gitopsRefs, gitopsState, isArgo, managedBy, pausePatch, sourceOf } from "../lib/gitops";
import { tr } from "../lib/i18n";
import { getState } from "../state/store";
import type { KObject, ResourceRef } from "../api/types";

/** Asks Argo CD or Flux to bring the cluster to what Git says, now. */
export async function syncNow(ctx: string, ref: ResourceRef, namespace: string, name: string, prune = false) {
  const o = await api.get(ctx, ref, namespace, name);
  const st = gitopsState(ref, o);
  if (isArgo(ref)) {
    if (st.busy) throw new Error(tr("Já há uma sincronização em andamento", "A sync is already running"));
    await api.patch(ctx, ref, namespace, name, argoSyncPatch(o, prune));
    return;
  }
  if (st.paused) throw new Error(tr("Está suspenso: retome antes de sincronizar", "It is suspended: resume it before syncing"));
  // The source first, so that a commit that Flux has not seen yet comes along.
  const from = sourceOf(o);
  const fromRef = from && gitopsRefs(getState().apiResources[ctx] ?? []).find((r) => r.kind === from.kind);
  let failed: unknown;
  if (from && fromRef) await api.patch(ctx, fromRef, from.namespace, from.name, fluxSyncPatch()).catch((e) => (failed = e));
  await api.patch(ctx, ref, namespace, name, fluxSyncPatch());
  if (failed) throw failed;
}

export async function setPaused(ctx: string, ref: ResourceRef, namespace: string, name: string, pause: boolean) {
  const o = await api.get(ctx, ref, namespace, name);
  if (!canPause(ref, o)) throw new Error(tr("Este app não tem sincronização automática", "This app has no automatic sync"));
  const after = await api.patch(ctx, ref, namespace, name, pausePatch(ref, pause));
  // An older Argo CD drops the field that it doesn't know, and would go on syncing.
  if (gitopsState(ref, after).paused !== pause) throw new Error(tr("Esta versão do Argo CD não sabe pausar a sincronização automática. Tire spec.syncPolicy.automated pelo YAML.", "This version of Argo CD can't pause the automatic sync. Remove spec.syncPolicy.automated in the YAML."));
}

/** What a sync with prune would delete. */
export const toPrune = (ref: ResourceRef, o: KObject) => managedBy(ref, o).filter((m) => m.prune);
