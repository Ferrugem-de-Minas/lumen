import { tr } from "../../lib/i18n";
import type { ReactNode } from "react";
import { ArrowUpDown, Ban, BellOff, BellRing, CirclePlay, FileCode2, Folder, Network, Pause, RotateCcw, ScrollText, SquareTerminal, Trash2, Waves } from "lucide-react";
import { api } from "../../api";
import { errMessage } from "../../api/gateway";
import { handleError } from "../../services/sso";
import { LOG_KINDS, openEditor, openFiles, openLogs, openNodeShell, openPodShell, openWorkloadLogsOf } from "../../services/dock";
import { startForward } from "../../services/forwards";
import { setState, toast } from "../../state/store";
import type { KObject, ResourceRef } from "../../api/types";
import { confirm } from "../../services/confirm";
import { isGitops } from "../../lib/gitops";
import { gitopsActions } from "../gitops/actions";
import { entryFor, isWatched, toggleWatch } from "../../services/monitor";

export interface ObjAction {
  id: string;
  label: string;
  icon: ReactNode;
  danger?: boolean;
  run: () => void;
}

export function actionsFor(ctx: string, ref: ResourceRef, o: KObject): ObjAction[] {
  const ns = o.metadata.namespace ?? "";
  const name = o.metadata.name;
  const out: ObjAction[] = [];
  const s = 14;
  if (LOG_KINDS.includes(ref.kind)) out.push({ id: "logs", label: "Logs", icon: <ScrollText size={s} />, run: () => openWorkloadLogsOf(ctx, ref.kind, o) });
  switch (ref.kind) {
    case "Pod":
      out.push({ id: "logs", label: "Logs", icon: <ScrollText size={s} />, run: () => openLogs(ctx, o) });
      out.push({ id: "shell", label: "Shell", icon: <SquareTerminal size={s} />, run: () => openPodShell(ctx, o) });
      out.push({ id: "files", label: tr("Arquivos", "Files"), icon: <Folder size={s} />, run: () => openFiles(ctx, o) });
      break;
    case "Deployment":
    case "StatefulSet":
    case "ReplicaSet":
      out.push({ id: "scale", label: tr("Escalar", "Scale"), icon: <ArrowUpDown size={s} />, run: () => setState({ modal: { kind: "scale", payload: { ctx, ref, obj: o } } }) });
      if (ref.kind !== "ReplicaSet")
        out.push({
          id: "restart", label: tr("Reiniciar rollout", "Restart rollout"), icon: <RotateCcw size={s} />,
          run: () => confirm(tr(`Reiniciar ${ref.kind} ${name}?`, `Restart ${ref.kind} ${name}?`), tr("Os pods são recriados aos poucos, como no kubectl rollout restart.", "Pods are recreated gradually, as in kubectl rollout restart."), async () => {
            await api.restart(ctx, ref, ns, name);
            toast("ok", tr(`Rollout de ${name} reiniciado`, `Rollout of ${name} restarted`));
          }),
        });
      break;
    case "DaemonSet":
      out.push({
        id: "restart", label: tr("Reiniciar rollout", "Restart rollout"), icon: <RotateCcw size={s} />,
        run: () => confirm(tr(`Reiniciar DaemonSet ${name}?`, `Restart DaemonSet ${name}?`), tr("Os pods são recriados nó a nó.", "Pods are recreated node by node."), async () => {
          await api.restart(ctx, ref, ns, name);
          toast("ok", tr(`Rollout de ${name} reiniciado`, `Rollout of ${name} restarted`));
        }),
      });
      break;
    case "CronJob":
      out.push({
        id: "trigger", label: tr("Executar agora", "Run now"), icon: <CirclePlay size={s} />,
        run: async () => {
          try {
            const job = await api.triggerCronJob(ctx, ns, name);
            toast("ok", tr(`Job ${job} criado`, `Job ${job} created`));
          } catch (e) {
            handleError(e, tr("Não consegui disparar o CronJob", "Couldn't trigger the CronJob"));
          }
        },
      });
      out.push({
        id: "suspend", label: o.spec?.suspend ? tr("Retomar", "Resume") : tr("Suspender", "Suspend"), icon: <Pause size={s} />,
        run: async () => {
          try {
            await api.patch(ctx, ref, ns, name, { spec: { suspend: !o.spec?.suspend } });
            toast("ok", o.spec?.suspend ? tr("CronJob retomado", "CronJob resumed") : tr("CronJob suspenso", "CronJob suspended"));
          } catch (e) {
            handleError(e);
          }
        },
      });
      break;
    case "Node":
      out.push({ id: "nodeshell", label: tr("Shell no nó", "Node shell"), icon: <SquareTerminal size={s} />, run: () => openNodeShell(ctx, name) });
      out.push({
        id: "cordon", label: o.spec?.unschedulable ? "Uncordon" : "Cordon", icon: <Ban size={s} />,
        run: async () => {
          try {
            await api.cordon(ctx, name, !o.spec?.unschedulable);
            toast("ok", o.spec?.unschedulable ? tr(`${name} aceita pods de novo`, `${name} accepts pods again`) : tr(`${name} não recebe novos pods`, `${name} no longer receives new pods`));
          } catch (e) {
            handleError(e);
          }
        },
      });
      out.push({
        id: "drain", label: tr("Drenar", "Drain"), icon: <Waves size={s} />, danger: true,
        run: () => confirm(tr(`Drenar o nó ${name}?`, `Drain the node ${name}?`), tr("Marca o nó como não agendável e despeja os pods (DaemonSets e pods estáticos ficam).", "Marks the node as unschedulable and evicts its pods (DaemonSets and static pods stay)."), async () => {
          const r = await api.drain(ctx, name);
          toast(r.failed.length ? "warn" : "ok", `Drain: ${r.evicted.length} despejados, ${r.skipped.length} ignorados`, r.failed.join("\n") || undefined);
        }, { danger: true, confirmLabel: tr("Drenar", "Drain") }),
      });
      break;
    case "Service": {
      const p = o.spec?.ports?.[0];
      if (p && o.spec?.selector)
        out.push({ id: "pf", label: `Port-forward ${p.port}`, icon: <Network size={s} />, run: () => setState({ modal: { kind: "forward", payload: { ctx, namespace: ns, kind: "service", name, ports: o.spec.ports.map((x: any) => x.port) } } }) });
      break;
    }
  }
  if (isGitops(ref)) out.push(...gitopsActions(ctx, ref, o));
  const watch = entryFor(ref.kind, o);
  if (watch) {
    const on = isWatched(ctx, watch);
    out.push({
      id: "monitor", label: on ? tr("Parar de monitorar", "Stop monitoring") : tr("Monitorar", "Monitor"), icon: on ? <BellOff size={s} /> : <BellRing size={s} />,
      run: () => toggleWatch(ctx, watch).catch((e) => handleError(e)),
    });
  }
  out.push({ id: "edit", label: tr("Editar YAML", "Edit YAML"), icon: <FileCode2 size={s} />, run: () => openEditor(ctx, ref, o) });
  out.push({
    id: "delete", label: tr("Excluir", "Delete"), icon: <Trash2 size={s} />, danger: true,
    run: () => confirm(tr(`Excluir ${ref.kind} ${name}?`, `Delete ${ref.kind} ${name}?`), ns ? tr(`Namespace ${ns}. Isso não pode ser desfeito.`, `Namespace ${ns}. This can't be undone.`) : tr("Isso não pode ser desfeito.", "This can't be undone."), async () => {
      await api.remove(ctx, ref, o.metadata.namespace, name);
      toast("ok", tr(`${ref.kind} ${name} excluído`, `${ref.kind} ${name} deleted`));
      setState((st) => (st.detail?.name === name ? { detail: null } : {}));
    }, { danger: true, confirmLabel: tr("Excluir", "Delete") }),
  });
  if (ref.kind === "Pod")
    out.push({
      id: "force-delete", label: tr("Forçar exclusão", "Force delete"), icon: <Trash2 size={s} />, danger: true,
      run: () => confirm(tr(`Forçar a exclusão do pod ${name}?`, `Force delete the pod ${name}?`), tr("O pod sai do cluster na hora, sem esperar os containers terminarem. Se o nó estiver fora do ar, eles podem continuar rodando nele. Use só em pods presos em Terminating.", "The pod leaves the cluster right away, without waiting for its containers to finish. If the node is down, they may keep running on it. Use it only for pods stuck in Terminating."), async () => {
        await api.remove(ctx, ref, o.metadata.namespace, name, true);
        toast("ok", tr(`Pod ${name} excluído`, `Pod ${name} deleted`));
        setState((st) => (st.detail?.name === name ? { detail: null } : {}));
      }, { danger: true, confirmLabel: tr("Forçar exclusão", "Force delete") }),
    });
  return out;
}

export async function restartMany(ctx: string, ref: ResourceRef, items: KObject[]) {
  let ok = 0;
  for (const o of items) {
    try {
      await api.restart(ctx, ref, o.metadata.namespace!, o.metadata.name);
      ok++;
    } catch (e) {
      toast("bad", tr(`Não consegui reiniciar ${o.metadata.name}`, `Couldn't restart ${o.metadata.name}`), errMessage(e));
    }
  }
  toast(ok < items.length ? "warn" : "ok", tr(`${ok} de ${items.length} reiniciados`, `${ok} of ${items.length} restarted`));
}

export async function deleteMany(ctx: string, ref: ResourceRef, items: KObject[]) {
  let fail = 0;
  for (const o of items) {
    try {
      await api.remove(ctx, ref, o.metadata.namespace, o.metadata.name);
    } catch (e) {
      fail++;
      toast("bad", `Falhou: ${o.metadata.name}`, errMessage(e));
    }
  }
  toast(fail ? "warn" : "ok", tr(`${items.length - fail} de ${items.length} excluídos`, `${items.length - fail} of ${items.length} deleted`));
}

export function forwardPort(ctx: string, namespace: string, kind: "pod" | "service", name: string, port: number) {
  return startForward(ctx, namespace, kind, name, port);
}
