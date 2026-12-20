import { locale, tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BellRing, Lock, MoreHorizontal, Search, ShieldAlert, Trash2 } from "lucide-react";
import { toast, useStore } from "../../state/store";
import { useWatch, usePoll } from "../../services/useWatch";
import { api } from "../../api";
import type { Column, ResourceDef, RowCtx } from "./catalog";
import type { KObject } from "../../api/types";
import { showDetail } from "../../services/navigation";
import { handleError, ssoLoginForActive } from "../../services/sso";
import { actionsFor, deleteMany } from "./objectActions";
import { confirm } from "../../services/confirm";
import { changeWatch, entryFor } from "../../services/monitor";
import { Button, Empty, IconButton, Spinner } from "../../components/ui";

const ROW_H = 38;

export function ResourceView({ def }: { def: ResourceDef }) {
  const ctx = useStore((s) => s.active)!;
  const selectedNs = useStore((s) => s.selectedNs[ctx] ?? []);
  const detail = useStore((s) => s.detail);
  const { items, loading, error, errorCode } = useWatch(ctx, def.ref, def.ref.namespaced ? selectedNs : []);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ o: KObject; x: number; y: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, h: 600 });

  const needsPodMetrics = def.ref.kind === "Pod";
  const needsNodeMetrics = def.ref.kind === "Node";
  const podM = usePoll(needsPodMetrics ? () => api.podMetrics(ctx, selectedNs.length === 1 ? selectedNs[0] : null) : null, 15000, [ctx, needsPodMetrics, selectedNs.join()]);
  const nodeM = usePoll(needsNodeMetrics ? () => api.nodeMetrics(ctx) : null, 15000, [ctx, needsNodeMetrics]);
  const rowCtx: RowCtx = { podMetrics: podM.data ?? undefined, nodeMetrics: nodeM.data ?? undefined };

  useEffect(() => setChecked(new Set()), [def.id, ctx]);

  const columns: Column[] = useMemo(
    () => [
      {
        key: "name",
        title: tr("Nome", "Name"),
        width: "minmax(220px, 2fr)",
        render: (o) => <span className="name-cell" title={o.metadata.name}>{o.metadata.name}</span>,
        sort: (o) => o.metadata.name,
      },
      ...def.columns,
    ],
    [def],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = items;
    if (q) {
      const terms = q.split(/\s+/);
      list = items.filter((o) => {
        const hay = `${o.metadata.name} ${o.metadata.namespace ?? ""} ${Object.entries(o.metadata.labels ?? {}).map(([k, v]) => `${k}=${v}`).join(" ")}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    }
    const col = columns.find((c) => c.key === sort.key);
    const f = col?.sort ?? ((o: KObject) => o.metadata.name);
    return [...list].sort((a, b) => {
      const x = f(a, rowCtx);
      const y = f(b, rowCtx);
      const r = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), locale, { numeric: true });
      return r * sort.dir || a.metadata.name.localeCompare(b.metadata.name);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, query, sort, columns, podM.data, nodeM.data]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScroll((s) => ({ ...s, h: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
    };
  }, []);

  const start = Math.max(0, Math.floor(scroll.top / ROW_H) - 10);
  const end = Math.min(filtered.length, start + Math.ceil(scroll.h / ROW_H) + 20);
  const grid = `34px ${columns.map((c) => c.width ?? "minmax(160px, 1fr)").join(" ")} 40px`;
  const allChecked = filtered.length > 0 && filtered.every((o) => checked.has(o.metadata.uid));

  const toggleAll = () => setChecked(allChecked ? new Set() : new Set(filtered.map((o) => o.metadata.uid)));
  const toggle = (uid: string) =>
    setChecked((s) => {
      const n = new Set(s);
      n.has(uid) ? n.delete(uid) : n.add(uid);
      return n;
    });

  const selectedItems = filtered.filter((o) => checked.has(o.metadata.uid));

  if (error && !items.length) {
    const forbidden = errorCode === "forbidden";
    const sso = errorCode === "sso_login_required" || errorCode === "unauthorized";
    return (
      <div className="view">
        <ViewHeader def={def} count={0} query={query} setQuery={setQuery} />
        <Empty icon={forbidden ? <Lock size={28} /> : <ShieldAlert size={28} />} title={forbidden ? tr("Sem permissão para listar", "No permission to list") : sso ? tr("Autenticação necessária", "Authentication required") : tr("Não consegui carregar", "Couldn't load")}>
          <p className="mono small">{error}</p>
          {forbidden && def.ref.namespaced && !selectedNs.length && <p>{tr("Escolha um namespace no seletor acima: seu usuário pode ter acesso só a alguns.", "Choose a namespace in the selector above: your user may only have access to some of them.")}</p>}
          {sso && <Button variant="primary" onClick={ssoLoginForActive}>{tr("Entrar com SSO", "Log in with SSO")}</Button>}
        </Empty>
      </div>
    );
  }

  return (
    <div className="view">
      <ViewHeader def={def} count={filtered.length} total={items.length} query={query} setQuery={setQuery}>
        {checked.size > 0 && (
          <div className="bulk">
            <span>{checked.size}{tr(" selecionados", " selected")}</span>
            {selectedItems.some((o) => entryFor(def.ref.kind, o)) && (
              <Button size="sm" icon={<BellRing size={13} />} onClick={async () => {
                try {
                  const r = await changeWatch(ctx, selectedItems.map((o) => entryFor(def.ref.kind, o)!).filter(Boolean));
                  toast("ok", tr(`${r.added.length} adicionados ao monitor de pods`, `${r.added.length} added to the pod monitor`));
                  setChecked(new Set());
                } catch (e) {
                  handleError(e);
                }
              }}>
                {tr("Monitorar", "Monitor")}
              </Button>
            )}
            <Button size="sm" variant="danger" icon={<Trash2 size={13} />} onClick={() => confirm(tr(`Excluir ${checked.size} ${def.title.toLowerCase()}?`, `Delete ${checked.size} ${def.title.toLowerCase()}?`), tr("Isso não pode ser desfeito.", "This can't be undone."), async () => { await deleteMany(ctx, def.ref, selectedItems); setChecked(new Set()); }, { danger: true, confirmLabel: tr("Excluir", "Delete") })}>
              {tr("Excluir", "Delete")}
            </Button>
          </div>
        )}
      </ViewHeader>
      {error && <div className="banner warn">{error}{tr(" — tentando reconectar…", " — trying to reconnect…")}</div>}
      <div className="table" role="table">
        <div className="thead" style={{ gridTemplateColumns: grid }} role="row">
          <div className="th"><input type="checkbox" checked={allChecked} onChange={toggleAll} aria-label={tr("Selecionar todos", "Select all")} /></div>
          {columns.map((c) => (
            <div
              key={c.key}
              className={`th ${c.align === "right" ? "right" : ""} ${c.sort || c.key === "name" ? "sortable" : ""}`}
              onClick={() => (c.sort || c.key === "name") && setSort((s) => ({ key: c.key, dir: s.key === c.key ? (s.dir === 1 ? -1 : 1) : 1 }))}
            >
              {c.title}
              {sort.key === c.key && (sort.dir === 1 ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
            </div>
          ))}
          <div className="th" />
        </div>
        <div className="tbody" ref={scroller} onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, h: e.currentTarget.clientHeight })}>
          {loading && <div className="table-loading"><Spinner />{tr(" carregando ", " loading ")}{def.title.toLowerCase()}…</div>}
          {!loading && !filtered.length && <Empty title={query ? tr("Nada corresponde à busca", "Nothing matches the search") : tr(`Nenhum item em ${def.title}`, `No items in ${def.title}`)} />}
          <div style={{ height: filtered.length * ROW_H, position: "relative" }}>
            {filtered.slice(start, end).map((o, i) => {
              const sel = detail?.name === o.metadata.name && detail?.namespace === o.metadata.namespace && detail.ref.kind === def.ref.kind;
              return (
                <div
                  key={o.metadata.uid}
                  role="row"
                  className={`tr ${sel ? "sel" : ""} ${checked.has(o.metadata.uid) ? "checked" : ""} ${o.metadata.deletionTimestamp ? "deleting" : ""}`}
                  style={{ gridTemplateColumns: grid, top: (start + i) * ROW_H, height: ROW_H }}
                  onClick={() => showDetail(def.ref, o)}
                  onContextMenu={(e) => { e.preventDefault(); setMenu({ o, x: e.clientX, y: e.clientY }); }}
                >
                  <div className="td" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={checked.has(o.metadata.uid)} onChange={() => toggle(o.metadata.uid)} aria-label={tr(`Selecionar ${o.metadata.name}`, `Select ${o.metadata.name}`)} />
                  </div>
                  {columns.map((c) => (
                    <div key={c.key} className={`td ${c.align === "right" ? "right" : ""}`}>{c.render(o, rowCtx)}</div>
                  ))}
                  <div className="td right">
                    <IconButton title={tr("Ações", "Actions")} onClick={(e) => { e.stopPropagation(); const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setMenu({ o, x: r.right - 200, y: r.bottom + 4 }); }}>
                      <MoreHorizontal size={15} />
                    </IconButton>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {menu && (
        <div className="menu" style={{ left: Math.min(menu.x, window.innerWidth - 220), top: Math.min(menu.y, window.innerHeight - 320) }} onClick={(e) => e.stopPropagation()}>
          {actionsFor(ctx, def.ref, menu.o).map((a) => (
            <button key={a.id} className={`menu-item ${a.danger ? "danger" : ""}`} onClick={() => { setMenu(null); a.run(); }}>
              {a.icon}
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ViewHeader({ def, count, total, query, setQuery, children }: { def: ResourceDef; count: number; total?: number; query: string; setQuery: (q: string) => void; children?: React.ReactNode }) {
  return (
    <div className="view-head">
      <div>
        <h1>{def.title}</h1>
        <div className="sub mono">{def.ref.group || "core"}/{def.ref.version} · {count}{total != null && total !== count ? ` de ${total}` : ""}{tr(" itens", " items")}</div>
      </div>
      <div className="spacer" />
      {children}
      <div className="search">
        <Search size={14} />
        <input placeholder={tr("Buscar por nome, namespace ou label", "Search by name, namespace or label")} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
    </div>
  );
}
