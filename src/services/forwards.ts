import { tr } from "../lib/i18n";
import { api } from "../api";
import { setState, toast } from "../state/store";
import { handleError } from "./sso";

export async function startForward(ctx: string, namespace: string, kind: "pod" | "service", name: string, port: number, localPort?: number) {
  try {
    const f = await api.pfStart(ctx, namespace, kind, name, port, localPort ?? null);
    setState((s) => ({ forwards: [...s.forwards, f] }));
    toast("ok", tr(`Port-forward ativo em ${f.url}`, `Port-forward active at ${f.url}`), `${kind}/${name}:${port}`);
    return f;
  } catch (e) {
    handleError(e, tr("Port-forward falhou", "Port-forward failed"));
  }
}

export async function stopForward(id: string) {
  await api.pfStop(id);
  setState((s) => ({ forwards: s.forwards.filter((f) => f.id !== id) }));
}
