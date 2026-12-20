import { tr } from "../../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { Package, RotateCcw, Search, Trash2, X } from "lucide-react";
import { api } from "../../api";
import { errMessage } from "../../api/gateway";
import { toast, useStore } from "../../state/store";
import { usePoll } from "../../services/useWatch";
import { confirm } from "../../services/confirm";
import { Badge, Button, Empty, Field, IconButton, Modal, Spinner, Tabs } from "../../components/ui";
import { YamlEditor } from "../../components/YamlEditor";

function statusTone(s: string) {
  return s === "deployed" ? "ok" : s === "failed" ? "bad" : s?.startsWith("pending") ? "warn" : "muted";
}

export function HelmReleasesView() {
  const ctx = useStore((s) => s.active)!;
  const sel = useStore((s) => s.selectedNs[ctx] ?? []);
  const ns = sel.length === 1 ? sel[0] : null;
  const [tick, setTick] = useState(0);
  const { data, error } = usePoll(() => api.helmList(ctx, ns), 10000, [ctx, ns, tick]);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<any | null>(null);
  const list = useMemo(() => (data ?? []).filter((r: any) => (sel.length <= 1 || sel.includes(r.namespace)) && `${r.name} ${r.chart}`.includes(q)), [data, q, sel]);
  return (
    <>
    <div className="view">
      <div className="view-head">
        <div><h1>{tr("Releases Helm", "Helm releases")}</h1><div className="sub">{list.length} releases</div></div>
        <div className="spacer" />
        <div className="search"><Search size={14} /><input placeholder={tr("Buscar release ou chart", "Search releases or charts")} value={q} onChange={(e) => setQ(e.target.value)} /></div>
      </div>
      {error && <Empty icon={<Package size={28} />} title={tr("Helm indisponível", "Helm unavailable")}>{error}</Empty>}
      {!data && !error && <div className="pad"><Spinner /></div>}
      {data && !error && (
        <div className="table simple">
          <div className="thead" style={{ gridTemplateColumns: "1.2fr 160px 1fr 110px 80px 120px 170px" }}>
            {[tr("Nome", "Name"), "Namespace", "Chart", "App", tr("Revisão", "Revision"), "Status", tr("Atualizado", "Updated")].map((h) => <div key={h} className="th">{h}</div>)}
          </div>
          <div className="tbody static">
            {list.map((r: any) => (
              <div key={`${r.namespace}/${r.name}`} className="tr static" style={{ gridTemplateColumns: "1.2fr 160px 1fr 110px 80px 120px 170px" }} onClick={() => setOpen(r)}>
                <div className="td name-cell">{r.name}</div>
                <div className="td dim">{r.namespace}</div>
                <div className="td mono small">{r.chart}</div>
                <div className="td mono small">{r.app_version}</div>
                <div className="td mono">{r.revision}</div>
                <div className="td"><Badge tone={statusTone(r.status)}>{r.status}</Badge></div>
                <div className="td dim small">{String(r.updated).slice(0, 19)}</div>
              </div>
            ))}
            {!list.length && <Empty title={tr("Nenhuma release", "No releases")} />}
          </div>
        </div>
      )}
    </div>
    {open && <ReleaseDrawer ctx={ctx} rel={open} onClose={() => setOpen(null)} onChanged={() => setTick((t) => t + 1)} />}
    </>
  );
}

function ReleaseDrawer({ ctx, rel, onClose, onChanged }: { ctx: string; rel: any; onClose: () => void; onChanged: () => void }) {
  const [tab, setTab] = useState<"values" | "manifest" | "history" | "notes">("values");
  const [text, setText] = useState<string | null>(null);
  const [history, setHistory] = useState<any[] | null>(null);
  const [allValues, setAllValues] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const dark = useStore((s) => s.settings?.theme !== "light");
  useEffect(() => {
    setText(null);
    const p =
      tab === "values" ? api.helmValues(ctx, rel.namespace, rel.name, allValues)
        : tab === "manifest" ? api.helmManifest(ctx, rel.namespace, rel.name)
          : tab === "notes" ? api.helmStatus(ctx, rel.namespace, rel.name).then((s) => s?.info?.notes ?? "")
            : api.helmHistory(ctx, rel.namespace, rel.name).then((h) => (setHistory(h), ""));
    p.then((t) => setText(t)).catch((e) => setText(`# ${errMessage(e)}`));
  }, [tab, allValues, ctx, rel]);
  return (
    <aside className="drawer">
      <div className="drawer-head">
        <div className="drawer-title">
          <div className="kind">{tr("Release Helm", "Helm release")}</div>
          <div className="name">{rel.name}</div>
          <div className="dim small">{rel.namespace} · {rel.chart} · rev {rel.revision}</div>
        </div>
        <IconButton title={tr("Fechar", "Close")} onClick={onClose}><X size={16} /></IconButton>
      </div>
      <div className="drawer-actions">
        <Button size="sm" variant="ghost" onClick={() => setUpgrading(true)}>{tr("Atualizar values", "Update values")}</Button>
        <Button size="sm" variant="danger" icon={<Trash2 size={13} />} onClick={() => confirm(tr(`Desinstalar ${rel.name}?`, `Uninstall ${rel.name}?`), tr(`Remove todos os recursos da release em ${rel.namespace}.`, `Removes all the release's resources in ${rel.namespace}.`), async () => {
          await api.helmUninstall(ctx, rel.namespace, rel.name);
          toast("ok", tr(`${rel.name} desinstalada`, `${rel.name} uninstalled`));
          onClose();
          onChanged();
        }, { danger: true, confirmLabel: tr("Desinstalar", "Uninstall") })}>{tr("Desinstalar", "Uninstall")}</Button>
      </div>
      <Tabs value={tab} onChange={setTab} items={[{ id: "values", label: "Values" }, { id: "manifest", label: "Manifest" }, { id: "history", label: tr("Histórico", "History") }, { id: "notes", label: tr("Notas", "Notes") }]} />
      <div className="drawer-body">
        {tab === "values" && <label className="check small pad-x"><input type="checkbox" checked={allValues} onChange={(e) => setAllValues(e.target.checked)} />{tr(" incluir valores padrão do chart", " include the chart's default values")}</label>}
        {text == null && <div className="pad"><Spinner /></div>}
        {text != null && tab !== "history" && <div className="drawer-yaml"><YamlEditor value={text} readOnly dark={dark} /></div>}
        {tab === "history" && history && (
          <div className="history">
            {[...history].reverse().map((h: any) => (
              <div key={h.revision} className="hist-row">
                <span className="mono strong">#{h.revision}</span>
                <Badge tone={statusTone(h.status)}>{h.status}</Badge>
                <span className="mono small">{h.chart}</span>
                <span className="dim small">{String(h.updated).slice(0, 19)}</span>
                <span className="small dim clip">{h.description}</span>
                <div className="spacer" />
                {h.revision !== rel.revision && Number(h.revision) !== Number(rel.revision) && (
                  <Button size="sm" icon={<RotateCcw size={12} />} onClick={() => confirm(tr(`Voltar ${rel.name} para a revisão ${h.revision}?`, `Roll ${rel.name} back to revision ${h.revision}?`), tr("O Helm cria uma nova revisão com o conteúdo da antiga.", "Helm creates a new revision with the contents of the old one."), async () => {
                    await api.helmRollback(ctx, rel.namespace, rel.name, Number(h.revision));
                    toast("ok", tr(`Rollback para #${h.revision} concluído`, `Rollback to #${h.revision} complete`));
                    onChanged();
                    onClose();
                  })}>Rollback</Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {upgrading && <InstallModal ctx={ctx} preset={{ release: rel.name, namespace: rel.namespace, chart: "", upgradeOf: rel }} onClose={() => setUpgrading(false)} onDone={onChanged} />}
    </aside>
  );
}

export function HelmChartsView() {
  const ctx = useStore((s) => s.active)!;
  const [q, setQ] = useState("");
  const [results, setResults] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [repoName, setRepoName] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [install, setInstall] = useState<any | null>(null);
  const { data: repos, error } = usePoll(() => api.helmRepos(ctx), 60000, [ctx, busy]);
  const search = async () => {
    setBusy(true);
    try {
      setResults(await api.helmSearch(ctx, q));
    } catch (e) {
      toast("bad", tr("Busca falhou", "Search failed"), errMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="view scroll">
      <div className="view-head"><div><h1>{tr("Charts Helm", "Helm charts")}</h1><div className="sub">{repos?.length ?? 0}{tr(" repositórios", " repositories")}</div></div></div>
      {error && <div className="banner warn">{error}</div>}
      <div className="card">
        <h3>{tr("Repositórios", "Repositories")}</h3>
        <div className="chips">{(repos ?? []).map((r) => <span key={r.name} className="chip" title={r.url}>{r.name}</span>)}</div>
        <div className="row gap6">
          <input className="input sm" placeholder={tr("nome (ex.: bitnami)", "name (e.g. bitnami)")} value={repoName} onChange={(e) => setRepoName(e.target.value)} />
          <input className="input sm mono grow" placeholder="https://charts.bitnami.com/bitnami" value={repoUrl} onChange={(e) => setRepoUrl(e.target.value)} />
          <Button size="sm" busy={busy} disabled={!repoName || !repoUrl} onClick={async () => {
            setBusy(true);
            try { await api.helmRepoAdd(ctx, repoName, repoUrl); toast("ok", tr(`Repositório ${repoName} adicionado`, `Repository ${repoName} added`)); setRepoName(""); setRepoUrl(""); }
            catch (e) { toast("bad", tr("Não consegui adicionar", "Couldn't add"), errMessage(e)); }
            finally { setBusy(false); }
          }}>{tr("Adicionar", "Add")}</Button>
        </div>
      </div>
      <div className="row gap6">
        <div className="search lg grow"><Search size={15} /><input placeholder={tr("Buscar charts nos repositórios", "Search charts in the repositories")} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && search()} /></div>
        <Button variant="primary" busy={busy} onClick={search}>{tr("Buscar", "Search")}</Button>
      </div>
      <div className="chart-grid">
        {(results ?? []).map((c) => (
          <div key={c.name + c.version} className="chart-card">
            <div className="row"><Package size={16} /><strong>{c.name}</strong><div className="spacer" /><span className="mono small dim">{c.version}</span></div>
            <div className="small dim clip2">{c.description}</div>
            <div className="row"><span className="small dim">app {c.app_version}</span><div className="spacer" /><Button size="sm" onClick={() => setInstall(c)}>{tr("Instalar", "Install")}</Button></div>
          </div>
        ))}
        {results && !results.length && <Empty title={tr("Nenhum chart encontrado", "No charts found")} />}
      </div>
      {install && <InstallModal ctx={ctx} preset={{ chart: install.name, version: install.version, release: install.name.split("/").pop(), namespace: "default" }} onClose={() => setInstall(null)} />}
    </div>
  );
}

function InstallModal({ ctx, preset, onClose, onDone }: { ctx: string; preset: { chart: string; version?: string; release: string; namespace: string; upgradeOf?: any }; onClose: () => void; onDone?: () => void }) {
  const [chart, setChart] = useState(preset.chart);
  const [version, setVersion] = useState(preset.version ?? "");
  const [release, setRelease] = useState(preset.release);
  const [ns, setNs] = useState(preset.namespace);
  const [values, setValues] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dark = useStore((s) => s.settings?.theme !== "light");
  useEffect(() => {
    if (preset.upgradeOf) {
      api.helmValues(ctx, preset.namespace, preset.release, false).then((v) => setValues(v.trim() === "null" ? "" : v));
      api.helmStatus(ctx, preset.namespace, preset.release).then((s) => setChart(`${s?.chart?.metadata?.name ?? ""}`)).catch(() => {});
    } else {
      api.helmShowValues(ctx, preset.chart, preset.version).then(setValues).catch((e) => setValues(`# ${errMessage(e)}`));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Modal wide title={preset.upgradeOf ? tr(`Atualizar ${preset.release}`, `Upgrade ${preset.release}`) : tr(`Instalar ${preset.chart}`, `Install ${preset.chart}`)} onClose={onClose}
      footer={<>
        <div className="spacer" />
        <Button variant="ghost" onClick={onClose}>{tr("Cancelar", "Cancel")}</Button>
        <Button variant="primary" busy={busy} onClick={async () => {
          setBusy(true);
          try {
            await api.helmUpgradeInstall(ctx, { namespace: ns, release, chart, version, values: values ?? "", createNamespace: true });
            toast("ok", `${release} ${preset.upgradeOf ? tr("atualizada", "upgraded") : tr("instalada", "installed")}`);
            onDone?.();
            onClose();
          } catch (e) {
            toast("bad", tr("Helm falhou", "Helm failed"), errMessage(e));
          } finally {
            setBusy(false);
          }
        }}>{preset.upgradeOf ? tr("Atualizar", "Upgrade") : tr("Instalar", "Install")}</Button>
      </>}>
      <div className="form-grid cols3">
        <Field label="Chart" hint={preset.upgradeOf ? tr("repo/chart ou caminho; vazio usa o mesmo", "repo/chart or path; leave empty to use the same one") : undefined}><input className="input mono" value={chart} onChange={(e) => setChart(e.target.value)} /></Field>
        <Field label="Release"><input className="input mono" value={release} disabled={!!preset.upgradeOf} onChange={(e) => setRelease(e.target.value)} /></Field>
        <Field label="Namespace"><input className="input mono" value={ns} disabled={!!preset.upgradeOf} onChange={(e) => setNs(e.target.value)} /></Field>
        <Field label={tr("Versão", "Version")}><input className="input mono" value={version} placeholder={tr("mais recente", "latest")} onChange={(e) => setVersion(e.target.value)} /></Field>
      </div>
      <div className="modal-editor">{values == null ? <Spinner /> : <YamlEditor value={values} onChange={setValues} dark={dark} />}</div>
    </Modal>
  );
}
