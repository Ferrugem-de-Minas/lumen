import { useMemo, useState } from "react";
import { GitBranch, RefreshCw, Search } from "lucide-react";
import { gitopsRefs, gitopsSource, gitopsState, isArgo } from "../../lib/gitops";
import { tr } from "../../lib/i18n";
import { showDetail } from "../../services/navigation";
import { useWatch } from "../../services/useWatch";
import { useStore } from "../../state/store";
import { Badge, Empty, IconButton, Spinner } from "../../components/ui";
import { gitopsActions } from "./actions";

const GRID = { gridTemplateColumns: "minmax(150px, 1.1fr) 120px 125px 145px 150px minmax(120px, 1.4fr) 140px 44px" };
const RANK = { bad: 0, warn: 1, info: 2, ok: 3, muted: 4 };
const NONE: string[] = [];

export function GitopsView() {
  const ctx = useStore((s) => s.active)!;
  const found = useStore((s) => s.apiResources[ctx]);
  const ns = useStore((s) => s.selectedNs[ctx] ?? NONE);
  const refs = useMemo(() => gitopsRefs(found ?? []), [found]);
  const [q, setQ] = useState("");
  // Always the same number of hooks: at most one watch for each kind that Lumen knows.
  const watches = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => useWatch(ctx, refs[i] ?? null, ns));
  const on = watches.slice(0, refs.length);
  const rows = on
    .flatMap((w, i) => w.items.map((o) => ({ ref: refs[i], o, st: gitopsState(refs[i], o), from: gitopsSource(refs[i], o) })))
    .filter((r) => `${r.o.metadata.namespace}/${r.o.metadata.name} ${r.ref.kind} ${r.from} ${r.st.text}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => RANK[a.st.tone] - RANK[b.st.tone] || a.o.metadata.name.localeCompare(b.o.metadata.name));
  const errors = [...new Set(on.map((w) => w.error).filter(Boolean))];
  const broken = rows.filter((r) => r.st.tone === "bad").length;

  if (!found) return <div className="pad"><Spinner /></div>;
  if (!refs.length) return <Empty icon={<GitBranch size={28} />} title={tr("Este cluster não tem Argo CD nem Flux", "This cluster has neither Argo CD nor Flux")} />;
  return (
    <div className="view">
      <div className="view-head">
        <div><h1>GitOps</h1><div className="sub">{rows.length} {tr("itens", "items")}{broken > 0 && <span className="warn-text"> · {broken} {tr("com problema", "with a problem")}</span>}</div></div>
        <div className="spacer" />
        <div className="search"><Search size={14} /><input placeholder={tr("Buscar app ou origem", "Search apps or sources")} value={q} onChange={(e) => setQ(e.target.value)} /></div>
      </div>
      {errors.map((e) => <div key={e} className="banner warn">{e}</div>)}
      {on.every((w) => w.loading) ? <div className="pad"><Spinner /></div> : (
        <div className="table simple">
          <div className="thead" style={GRID}>
            {[tr("Nome", "Name"), "Namespace", tr("Tipo", "Kind"), "Status", "Sync", tr("Origem", "Source"), tr("Revisão", "Revision"), ""].map((h, i) => <div key={i} className="th">{h}</div>)}
          </div>
          <div className="tbody static">
            {rows.map(({ ref, o, st, from }) => {
              const sync = gitopsActions(ctx, ref, o).find((a) => a.id === "sync");
              return (
                <div key={o.metadata.uid} className="tr static" style={GRID} onClick={() => showDetail(ref, o)}>
                  <div className="td name-cell"><span className="clip" title={o.metadata.name}>{o.metadata.name}</span></div>
                  <div className="td dim">{o.metadata.namespace}</div>
                  <div className="td small">{isArgo(ref) ? "Argo CD" : ref.kind}</div>
                  <div className="td"><span title={st.message}><Badge tone={st.tone}>{st.text}</Badge></span></div>
                  <div className="td">{st.sync && <Badge tone={st.sync === "Synced" ? "ok" : "warn"}>{st.sync}</Badge>}{isArgo(ref) && st.paused && <span className="dim small manual-sync" title={tr("Sem sincronização automática", "No automatic sync")}>manual</span>}</div>
                  <div className="td mono small"><span className="clip" title={from}>{from}</span></div>
                  <div className="td mono small"><span className="clip" title={st.revision}>{st.revision}</span></div>
                  <div className="td">{sync && <IconButton title={sync.label} onClick={(e) => { e.stopPropagation(); sync.run(); }}><RefreshCw size={13} /></IconButton>}</div>
                </div>
              );
            })}
            {!rows.length && <Empty title={tr("Nada por aqui", "Nothing here")} />}
          </div>
        </div>
      )}
    </div>
  );
}
