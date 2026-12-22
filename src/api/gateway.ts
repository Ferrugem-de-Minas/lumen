import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { AppErr } from "./types";

export function errMessage(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as AppErr).message);
  return String(e);
}
export function errCode(e: unknown): string {
  if (e && typeof e === "object" && "code" in e) return String((e as AppErr).code);
  return "error";
}

export const call = <T>(cmd: string, args?: Record<string, unknown>) => invoke<T>(cmd, args);

type Handler<T> = (m: T) => void;

/**
 * Um único listener por canal, despachando por id. Mensagens que chegam antes do
 * handler ser registrado (o id só volta quando o invoke termina) ficam num buffer.
 */
export function channel<T extends { id: string }>(event: string) {
  const handlers = new Map<string, Handler<T>>();
  const pending = new Map<string, { at: number; msgs: T[] }>();
  // Listening on the window, and not globally, leaves out what belongs to the other windows.
  getCurrentWebviewWindow().listen<T>(event, (e) => {
    const h = handlers.get(e.payload.id);
    if (h) return h(e.payload);
    const p = pending.get(e.payload.id) ?? { at: Date.now(), msgs: [] };
    if (p.msgs.length < 2000) p.msgs.push(e.payload);
    pending.set(e.payload.id, p);
    const now = Date.now();
    for (const [k, v] of pending) if (now - v.at > 30_000) pending.delete(k);
  });
  return {
    on(id: string, h: Handler<T>) {
      handlers.set(id, h);
      const p = pending.get(id);
      if (p) {
        pending.delete(id);
        p.msgs.forEach(h);
      }
      return () => {
        handlers.delete(id);
      };
    },
  };
}
