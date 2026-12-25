import { CirclePlay, Pause, RefreshCw } from "lucide-react";
import { canPause, gitopsState, isArgo } from "../../lib/gitops";
import { tr } from "../../lib/i18n";
import { confirm } from "../../services/confirm";
import { setPaused, syncNow, toPrune } from "../../services/gitops";
import { toast } from "../../state/store";
import type { KObject, ResourceRef } from "../../api/types";
import type { ObjAction } from "../resources/objectActions";

export function gitopsActions(ctx: string, ref: ResourceRef, o: KObject): ObjAction[] {
  const { name, namespace = "" } = o.metadata;
  const st = gitopsState(ref, o);
  const out: ObjAction[] = [];
  const s = 14;
  const sync = (prune: boolean) => async () => {
    await syncNow(ctx, ref, namespace, name, prune);
    toast("ok", tr(`Sincronização de ${name} pedida`, `Sync of ${name} requested`));
  };
  if (isArgo(ref) || !st.paused)
    out.push({
      id: "sync", label: tr("Sincronizar", "Sync"), icon: <RefreshCw size={s} />,
      run: () => confirm(tr(`Sincronizar ${name}?`, `Sync ${name}?`), tr("O cluster passa a ter o que está na origem agora.", "The cluster gets what is in the source now."), sync(false), { confirmLabel: tr("Sincronizar", "Sync") }),
    });
  const gone = toPrune(ref, o);
  if (gone.length)
    out.push({
      id: "sync-prune", label: tr("Sincronizar e remover", "Sync and prune"), icon: <RefreshCw size={s} />, danger: true,
      run: () => confirm(tr(`Sincronizar ${name} e remover ${gone.length}?`, `Sync ${name} and prune ${gone.length}?`), (
        <>
          <p>{tr("Estes recursos não estão mais na origem e são excluídos do cluster:", "These resources are no longer in the source and are deleted from the cluster:")}</p>
          {gone.map((m) => <div key={`${m.kind}/${m.namespace}/${m.name}`} className="mono small">{m.kind} {m.namespace && `${m.namespace}/`}{m.name}</div>)}
        </>
      ), sync(true), { danger: true, confirmLabel: tr("Sincronizar e remover", "Sync and prune") }),
    });
  if (canPause(ref, o)) {
    const flux = !isArgo(ref);
    out.push({
      id: "pause", icon: st.paused ? <CirclePlay size={s} /> : <Pause size={s} />,
      label: st.paused ? tr("Retomar", "Resume") : flux ? tr("Suspender", "Suspend") : tr("Pausar automática", "Pause auto-sync"),
      run: () => confirm(st.paused ? tr(`Retomar ${name}?`, `Resume ${name}?`) : tr(`Parar a sincronização automática de ${name}?`, `Stop the automatic sync of ${name}?`),
        st.paused ? tr("O que foi mudado à mão no cluster pode ser desfeito.", "What was changed by hand in the cluster may be undone.") : tr("Mudanças na origem deixam de chegar ao cluster até você retomar.", "Changes in the source stop reaching the cluster until you resume it."),
        async () => {
          await setPaused(ctx, ref, namespace, name, !st.paused);
          toast("ok", st.paused ? tr(`${name} retomado`, `${name} resumed`) : tr(`${name} parado`, `${name} stopped`));
        }, { confirmLabel: st.paused ? tr("Retomar", "Resume") : tr("Parar", "Stop") }),
    });
  }
  return out;
}
