import { api, transferChannel } from "../api";
import type { FileTarget } from "../api/types";

export interface Copy {
  id: string;
  done: Promise<number>;
}

/** Copies between the computer and a container. `target.path` is a folder when sending. */
export async function startCopy(ctx: string, way: "download" | "upload", target: FileTarget, local: string, dir: boolean, onBytes: (n: number) => void = () => {}): Promise<Copy> {
  const id = way === "download" ? await api.filesDownload(ctx, target, local, dir) : await api.filesUpload(ctx, target, local);
  const done = new Promise<number>((resolve, reject) => {
    // The end may already be waiting, and then the handler runs before `on` returns.
    let off: (() => void) | null = null;
    let ended = false;
    off = transferChannel.on(id, (m) => {
      onBytes(m.bytes);
      if (!m.done) return;
      ended = true;
      off?.();
      if (m.error) reject(new Error(m.error));
      else resolve(m.bytes);
    });
    if (ended) off();
  });
  return { id, done };
}

export const joinPath = (dir: string, name: string) => (dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`);
export const parentPath = (path: string) => path.replace(/\/[^/]*\/?$/, "") || "/";
