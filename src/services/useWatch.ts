import { useEffect, useRef, useState } from "react";
import { api, watchChannel } from "../api";
import { errCode, errMessage } from "../api/gateway";
import type { KObject, ResourceRef } from "../api/types";

export interface WatchState {
  items: KObject[];
  loading: boolean;
  error: string | null;
  errorCode: string | null;
}

/**
 * Lista + watch de um tipo de recurso. Com um namespace só, o watch é feito no
 * namespace (útil quando o RBAC não deixa listar no cluster inteiro); com vários,
 * observa tudo e filtra aqui.
 */
export function useWatch(ctx: string | null, ref: ResourceRef | null, namespaces: string[] = [], enabled = true): WatchState {
  const [state, setState] = useState<WatchState>({ items: [], loading: true, error: null, errorCode: null });
  const map = useRef(new Map<string, KObject>());
  const nsKey = namespaces.join(",");
  const refKey = ref ? `${ref.group}/${ref.version}/${ref.plural}` : "";

  useEffect(() => {
    if (!ctx || !ref || !enabled) return;
    let watchId: string | null = null;
    let off: (() => void) | null = null;
    let cancelled = false;
    map.current = new Map();
    setState({ items: [], loading: true, error: null, errorCode: null });
    const single = ref.namespaced && namespaces.length === 1 ? namespaces[0] : null;
    const allowed = ref.namespaced && namespaces.length > 1 ? new Set(namespaces) : null;
    const keep = (o: KObject) => !allowed || allowed.has(o.metadata.namespace ?? "");
    // A lista inicial chega em pedaços e só substitui a atual quando termina,
    // para a tabela não piscar quando o watch precisa listar de novo.
    let staging = new Map<string, KObject>();
    let frame = 0;
    const flush = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!cancelled) setState({ items: Array.from(map.current.values()), loading: false, error: null, errorCode: null });
      });
    };
    api
      .watchStart(ctx, ref, single)
      .then((id) => {
        if (cancelled) {
          api.watchStop(id);
          return;
        }
        watchId = id;
        off = watchChannel.on(id, (m) => {
          if (m.type === "resetChunk") {
            if (m.first) staging = new Map();
            for (const o of m.items) if (keep(o)) staging.set(o.metadata.uid, o);
          } else if (m.type === "resetDone") {
            map.current = staging;
            staging = new Map();
            flush();
          } else if (m.type === "batch") {
            for (const o of m.upserts) if (keep(o)) map.current.set(o.metadata.uid, o);
            for (const o of m.deletes) map.current.delete(o.metadata.uid);
            flush();
          } else if (m.type === "error") {
            setState((s) => ({ ...s, loading: false, error: m.message, errorCode: m.code }));
          }
        });
      })
      .catch((e) => !cancelled && setState({ items: [], loading: false, error: errMessage(e), errorCode: errCode(e) }));
    return () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
      off?.();
      if (watchId) api.watchStop(watchId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx, refKey, nsKey, enabled]);

  return state;
}

export function usePoll<T>(fn: (() => Promise<T>) | null, ms: number, deps: unknown[]): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!fn) return;
    let alive = true;
    const run = () =>
      fn()
        .then((d) => alive && (setData(d), setError(null)))
        .catch((e) => alive && setError(errMessage(e)));
    run();
    const t = setInterval(run, ms);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error };
}
