import { tr } from "../../lib/i18n";
import { useEffect, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { ArrowUp, Download, File, FileUp, Folder, FolderUp, Link2, RefreshCw, X } from "lucide-react";
import { api } from "../../api";
import { errCode, errMessage } from "../../api/gateway";
import type { FileEntry, FileTarget } from "../../api/types";
import { toast, useStore, type DockTab } from "../../state/store";
import { bytes, shortTime } from "../../lib/format";
import { joinPath, parentPath, startCopy } from "../../services/transfers";
import { Button, Empty, IconButton, Spinner } from "../../components/ui";

type FilesTab = Extract<DockTab, { kind: "files" }>;

interface Running {
  id: string;
  label: string;
  bytes: number;
  total: number | null;
}

/** The files of a container, with copies in both directions. */
export function FilesView({ tab }: { tab: FilesTab }) {
  const [container, setContainer] = useState(tab.container);
  const [helpers, setHelpers] = useState<Record<string, string>>({});
  const [path, setPath] = useState("/");
  const [typed, setTyped] = useState("/");
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<{ code: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [copies, setCopies] = useState<Running[]>([]);
  const image = useStore((s) => s.settings?.debugImage ?? "");
  const turn = useRef(0);

  const target = (p: string): FileTarget => ({ namespace: tab.namespace, pod: tab.pod, container, helper: helpers[container] ?? null, path: p });
  const load = async (p: string) => {
    const mine = ++turn.current;
    setBusy(true);
    try {
      const l = await api.filesList(tab.ctx, target(p));
      if (mine !== turn.current) return;
      setPath(l.path);
      setTyped(l.path);
      setEntries(l.entries);
      setError(null);
    } catch (e) {
      if (mine === turn.current) setError({ code: errCode(e), text: errMessage(e) });
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };
  useEffect(() => {
    setEntries(null);
    setError(null);
    load("/");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [container, helpers[container]]);

  const addHelper = async () => {
    setAdding(true);
    try {
      const name = await api.filesAddHelper(tab.ctx, target("/"));
      setHelpers((h) => ({ ...h, [container]: name }));
    } catch (e) {
      toast("bad", tr("Não consegui criar o container temporário", "Couldn't create the temporary container"), errMessage(e));
    } finally {
      setAdding(false);
    }
  };

  const copy = async (way: "download" | "upload", label: string, t: FileTarget, local: string, dir: boolean, total: number | null) => {
    let id = "";
    try {
      const c = await startCopy(tab.ctx, way, t, local, dir, (n) => setCopies((l) => l.map((x) => (x.id === id ? { ...x, bytes: n } : x))));
      id = c.id;
      setCopies((l) => [...l, { id, label, bytes: 0, total }]);
      const n = await c.done;
      toast("ok", way === "download" ? tr(`${label} baixado`, `${label} downloaded`) : tr(`${label} enviado`, `${label} uploaded`), `${bytes(n)} · ${way === "download" ? local : t.path}`);
      if (way === "upload") load(t.path);
    } catch (e) {
      toast("bad", tr(`Não consegui copiar ${label}`, `Couldn't copy ${label}`), errMessage(e));
    } finally {
      setCopies((l) => l.filter((x) => x.id !== id));
    }
  };
  const download = async (e: FileEntry) => {
    const local = await save({ defaultPath: e.name });
    if (local) copy("download", e.name, target(joinPath(path, e.name)), local, e.kind === "dir", e.kind === "file" ? e.size : null);
  };
  const upload = async (directory: boolean) => {
    const local = await open({ directory, multiple: false });
    if (typeof local === "string") copy("upload", local.split(/[\\/]/).filter(Boolean).pop() ?? local, target(path), local, directory, null);
  };
  const openEntry = (e: FileEntry) => {
    // A link may point to a folder or a file: only listing it tells.
    if (e.kind === "dir" || e.kind === "link") load(joinPath(path, e.name));
    else if (e.kind === "file") download(e);
  };
  const noShell = error?.code === "no_shell";

  return (
    <div className="logs">
      <div className="logs-bar">
        {tab.containers.length > 1 && (
          <select value={container} onChange={(e) => setContainer(e.target.value)} className="select sm" title="Container">
            {tab.containers.map((c) => <option key={c}>{c}</option>)}
          </select>
        )}
        <IconButton title={tr("Pasta acima", "Parent folder")} onClick={() => load(parentPath(path))}><ArrowUp size={14} /></IconButton>
        <form className="files-form" onSubmit={(e) => { e.preventDefault(); load(typed || "/"); }}>
          <input className="input sm mono files-path" value={typed} aria-label={tr("Caminho", "Path")} onChange={(e) => setTyped(e.target.value)} />
        </form>
        <IconButton title={tr("Atualizar", "Refresh")} onClick={() => load(path)}><RefreshCw size={14} /></IconButton>
        <Button size="sm" icon={<FileUp size={13} />} disabled={!entries} onClick={() => upload(false)}>{tr("Enviar arquivo", "Upload file")}</Button>
        <Button size="sm" icon={<FolderUp size={13} />} disabled={!entries} onClick={() => upload(true)}>{tr("Enviar pasta", "Upload folder")}</Button>
      </div>
      {copies.map((c) => (
        <div key={c.id} className="logs-bar small">
          <Spinner small /> <span className="clip">{c.label}</span>
          <span className="mono">{bytes(c.bytes)}{c.total ? ` / ${bytes(c.total)}` : ""}</span>
          <div className="spacer" />
          <IconButton title={tr("Cancelar a cópia", "Cancel the copy")} onClick={() => api.filesCancel(c.id)}><X size={13} /></IconButton>
        </div>
      ))}
      <div className="files-body">
        {noShell && (
          <Empty title={error!.text}>
            <p className="small">{tr(`O Lumen pode pôr no pod um container temporário (${image}) que enxerga estes arquivos. Ele para sozinho em 4 horas, mas continua na lista do pod até o pod ser recriado.`, `Lumen can add a temporary container (${image}) to the pod that sees these files. It stops by itself in 4 hours, but stays listed in the pod until the pod is recreated.`)}</p>
            <Button variant="primary" busy={adding} onClick={addHelper}>{tr("Usar container temporário", "Use a temporary container")}</Button>
          </Empty>
        )}
        {error && !noShell && <div className="logs-error">{error.text}</div>}
        {!entries && !error && <div className="pad"><Spinner /></div>}
        {entries && !noShell && (
          <table className={`files ${busy ? "busy" : ""}`}>
            <thead><tr><th>{tr("Nome", "Name")}</th><th className="right">{tr("Tamanho", "Size")}</th><th>{tr("Modificado", "Modified")}</th><th>{tr("Permissões", "Permissions")}</th><th>{tr("Dono", "Owner")}</th><th /></tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.name}>
                  <td>
                    <button className="file-name" onClick={() => openEntry(e)} title={e.link ?? e.name}>
                      {e.kind === "dir" ? <Folder size={13} /> : e.kind === "link" ? <Link2 size={13} /> : <File size={13} />}
                      <span className="clip">{e.name}</span>{e.link && <span className="dim clip">→ {e.link}</span>}
                    </button>
                  </td>
                  <td className="right mono">{e.kind === "file" ? bytes(e.size) : ""}</td>
                  <td className="dim">{e.modified ? shortTime(e.modified) : ""}</td>
                  <td className="mono dim">{e.mode}</td>
                  <td className="mono dim">{e.owner}</td>
                  <td className="right">{e.kind !== "other" && <IconButton title={tr("Baixar", "Download")} onClick={() => download(e)}><Download size={13} /></IconButton>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {entries?.length === 0 && !error && <div className="dim pad small">{tr("Pasta vazia", "Empty folder")}</div>}
      </div>
    </div>
  );
}
