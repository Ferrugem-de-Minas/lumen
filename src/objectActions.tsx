import type { ReactNode } from "react";
import { ArrowUpDown, Ban, CirclePlay, FileCode2, Network, Pause, RotateCcw, ScrollText, SquareTerminal, Trash2, Waves } from "lucide-react";
import { api, errMessage } from "./api";
import { handleError, openEditor, openLogs, openNodeShell, openPodShell, startForward } from "./actions";
import { setState, toast } from "./store";
import type { KObject, ResourceRef } from "./types";

export interface ObjAction {
  id: string;
  label: string;
  icon: ReactNode;
  danger?: boolean;
  run: () => void;
}

export function confirm(title: string, body: ReactNode, onConfirm: () => Promise<void> | void, opts: { danger?: boolean; confirmLabel?: string } = {}) {
  setState({ modal: { kind: "confirm", payload: { title, body, onConfirm, ...opts } } });
}

export function actionsFor(ctx: string, ref: ResourceRef, o: KObject): ObjAction[] {
  const ns = o.metadata.namespace ?? "";
  const name = o.metadata.name;
  const out: ObjAction[] = [];
  const s = 14;
  switch (ref.kind) {
    case "Pod":
      out.push({ id: "logs", label: "Logs", icon: <ScrollText size={s} />, run: () => openLogs(ctx, o) });
      out.push({ id: "shell", label: "Shell", icon: <SquareTerminal size={s} />, run: () => openPodShell(ctx, o) });
      break;
    case "Deployment":
    case "StatefulSet":
    case "ReplicaSet":
      out.push({ id: "scale", label: "Escalar", icon: <ArrowUpDown size={s} />, run: () => setState({ modal: { kind: "scale", payload: { ctx, ref, obj: o } } }) });
      if (ref.kind !== "ReplicaSet")
        out.push({
          id: "restart", label: "Reiniciar rollout", icon: <RotateCcw size={s} />,
          run: () => confirm(`Reiniciar ${ref.kind} ${name}?`, "Os pods são recriados aos poucos, como no kubectl rollout restart.", async () => {
            await api.restart(ctx, ref, ns, name);
            toast("ok", `Rollout de ${name} reiniciado`);
          }),
        });
      break;
    case "DaemonSet":
      out.push({
        id: "restart", label: "Reiniciar rollout", icon: <RotateCcw size={s} />,
        run: () => confirm(`Reiniciar DaemonSet ${name}?`, "Os pods são recriados nó a nó.", async () => {
          await api.restart(ctx, ref, ns, name);
          toast("ok", `Rollout de ${name} reiniciado`);
        }),
      });
      break;
    case "CronJob":
      out.push({
        id: "trigger", label: "Executar agora", icon: <CirclePlay size={s} />,
        run: async () => {
          try {
            const job = await api.triggerCronJob(ctx, ns, name);
            toast("ok", `Job ${job} criado`);
          } catch (e) {
            handleError(e, "Não consegui disparar o CronJob");
          }
        },
      });
      out.push({
        id: "suspend", label: o.spec?.suspend ? "Retomar" : "Suspender", icon: <Pause size={s} />,
        run: async () => {
          try {
            await api.applyYaml(ctx, JSON.stringify({ apiVersion: "batch/v1", kind: "CronJob", metadata: { name, namespace: ns }, spec: { suspend: !o.spec?.suspend } }), ns);
            toast("ok", o.spec?.suspend ? "CronJob retomado" : "CronJob suspenso");
          } catch (e) {
            handleError(e);
          }
        },
      });
      break;
    case "Node":
      out.push({ id: "nodeshell", label: "Shell no nó", icon: <SquareTerminal size={s} />, run: () => openNodeShell(ctx, name) });
      out.push({
        id: "cordon", label: o.spec?.unschedulable ? "Uncordon" : "Cordon", icon: <Ban size={s} />,
        run: async () => {
          try {
            await api.cordon(ctx, name, !o.spec?.unschedulable);
            toast("ok", o.spec?.unschedulable ? `${name} aceita pods de novo` : `${name} não recebe novos pods`);
          } catch (e) {
            handleError(e);
          }
        },
      });
      out.push({
        id: "drain", label: "Drenar", icon: <Waves size={s} />, danger: true,
        run: () => confirm(`Drenar o nó ${name}?`, "Marca o nó como não agendável e despeja os pods (DaemonSets e pods estáticos ficam).", async () => {
          const r = await api.drain(ctx, name);
          toast(r.failed.length ? "warn" : "ok", `Drain: ${r.evicted.length} despejados, ${r.skipped.length} ignorados`, r.failed.join("\n") || undefined);
        }, { danger: true, confirmLabel: "Drenar" }),
      });
      break;
    case "Service": {
      const p = o.spec?.ports?.[0];
      if (p && o.spec?.selector)
        out.push({ id: "pf", label: `Port-forward ${p.port}`, icon: <Network size={s} />, run: () => setState({ modal: { kind: "forward", payload: { ctx, namespace: ns, kind: "service", name, ports: o.spec.ports.map((x: any) => x.port) } } }) });
      break;
    }
  }
  out.push({ id: "edit", label: "Editar YAML", icon: <FileCode2 size={s} />, run: () => openEditor(ctx, ref, o) });
  out.push({
    id: "delete", label: "Excluir", icon: <Trash2 size={s} />, danger: true,
    run: () => confirm(`Excluir ${ref.kind} ${name}?`, ns ? `Namespace ${ns}. Isso não pode ser desfeito.` : "Isso não pode ser desfeito.", async () => {
      await api.remove(ctx, ref, o.metadata.namespace, name);
      toast("ok", `${ref.kind} ${name} excluído`);
      setState((st) => (st.detail?.name === name ? { detail: null } : {}));
    }, { danger: true, confirmLabel: "Excluir" }),
  });
  return out;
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
  toast(fail ? "warn" : "ok", `${items.length - fail} de ${items.length} excluídos`);
}

export function forwardPort(ctx: string, namespace: string, kind: "pod" | "service", name: string, port: number) {
  return startForward(ctx, namespace, kind, name, port);
}
