import { locale, tr } from "../../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, BellRing, CircleHelp, Columns3, ListChecks, RotateCcw, Lock, MoreHorizontal, Search, ShieldAlert, Trash2, X } from "lucide-react";
import { toast, useStore } from "../../state/store";
import { useWatch, usePoll } from "../../services/useWatch";
import { api } from "../../api";
import type { Column, ResourceDef, RowCtx } from "./catalog";
import type { KObject } from "../../api/types";
import { showDetail } from "../../services/navigation";
import { handleError, ssoLoginForActive } from "../../services/sso";
import { actionsFor, deleteMany, restartMany } from "./objectActions";
import { confirm } from "../../services/confirm";
import { changeWatch, entryFor } from "../../services/monitor";
import { Button, Empty, IconButton, Spinner } from "../../components/ui";
import { searchObjects } from "../../lib/search";
import type { Tone } from "../../lib/status";
import { hiddenColumns, toggleColumn } from "../../lib/columns";
import { saveSettings } from "../../services/clusters";

const ROW_H = 38;

export function ResourceView({ def }: { def: ResourceDef }) {
  const ctx = useStore((s) => s.active)!;
  const selectedNs = useStore((s) => s.selectedNs[ctx] ?? []);
  const detail = useStore((s) => s.detail);
  const { items, loading, error, errorCode } = useWatch(ctx, def.ref, def.ref.namespaced ? selectedNs : []);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 }>({ key: "name", dir: 1 });
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [facets, setFacets] = useState<Set<string>>(new Set());
  const [onlyChecked, setOnlyChecked] = useState(false);
  const anchor = useRef<string | null>(null);
  const [menu, setMenu] = useState<{ o: KObject; x: number; y: number } | null>(null);
  const [colMenu, setColMenu] = useState<{ x: number; y: number } | null>(null);
  const savedHidden = useStore((s) => s.settings?.hiddenColumns?.[def.id]);
  const scroller = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, h: 600 });

  const needsPodMetrics = def.ref.kind === "Pod";
  const needsNodeMetrics = def.ref.kind === "Node";
  const podM = usePoll(needsPodMetrics ? () => api.podMetrics(ctx, selectedNs.length === 1 ? selectedNs[0] : null) : null, 15000, [ctx, needsPodMetrics, selectedNs.join()]);
  const nodeM = usePoll(needsNodeMetrics ? () => api.nodeMetrics(ctx) : null, 15000, [ctx, needsNodeMetrics]);
  const rowCtx: RowCtx = { podMetrics: podM.data ?? undefined, nodeMetrics: nodeM.data ?? undefined };

  useEffect(() => {
    setChecked(new Set());
    setFacets(new Set());
    setOnlyChecked(false);
    anchor.current = null;
  }, [def.id, ctx]);

  const allColumns: Column[] = useMemo(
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
  const hidden = useMemo(() => hiddenColumns(def.columns, savedHidden), [def, savedHidden]);
  const columns = useMemo(() => allColumns.filter((c) => !hidden.has(c.key)), [allColumns, hidden]);
  const switchColumn = (key: string) =>
    saveSettings((s) => {
      s.hiddenColumns = { ...(s.hiddenColumns ?? {}), [def.id]: toggleColumn(def.columns, s.hiddenColumns?.[def.id], key) };
    }).catch(handleError);

  const searched = useMemo(() => searchObjects(items, query, def.ref.kind), [items, query, def]);

  /** How many items of each status the search found, for the quick filters. */
  const facetCounts = useMemo(() => {
    if (!def.facet) return [];
    const m = new Map<string, { tone: Tone; n: number }>();
    for (const o of searched) {
      const f = def.facet(o);
      const e = m.get(f.text);
      if (e) e.n++;
      else m.set(f.text, { tone: f.tone, n: 1 });
    }
    for (const f of facets) if (!m.has(f)) m.set(f, { tone: "muted", n: 0 });
    return [...m.entries()].map(([text, e]) => ({ text, ...e })).sort((a, b) => b.n - a.n || a.text.localeCompare(b.text));
  }, [searched, def, facets]);

  const filtered = useMemo(() => {
    let list = searched;
    if (def.facet && facets.size) list = list.filter((o) => facets.has(def.facet!(o).text));
    if (onlyChecked) list = list.filter((o) => checked.has(o.metadata.uid));
    const col = allColumns.find((c) => c.key === sort.key);
    const f = col?.sort ?? ((o: KObject) => o.metadata.name);
    return [...list].sort((a, b) => {
      const x = f(a, rowCtx);
      const y = f(b, rowCtx);
      const r = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), locale, { numeric: true });
      return r * sort.dir || a.metadata.name.localeCompare(b.metadata.name);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searched, facets, onlyChecked, checked, sort, allColumns, podM.data, nodeM.data]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScroll((s) => ({ ...s, h: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const close = () => {
      setMenu(null);
      setColMenu(null);
    };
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
  const someChecked = !allChecked && filtered.some((o) => checked.has(o.metadata.uid));

  // "Select all" acts on what is visible and keeps what was selected before under other searches.
  const toggleAll = () =>
    setChecked((s) => {
      const n = new Set(s);
      for (const o of filtered) allChecked ? n.delete(o.metadata.uid) : n.add(o.metadata.uid);
      return n;
    });
  /** With Shift, selects or clears everything between the last clicked item and this one. */
  const toggle = (uid: string, range = false) => {
    const from = range && anchor.current ? filtered.findIndex((o) => o.metadata.uid === anchor.current) : -1;
    const to = filtered.findIndex((o) => o.metadata.uid === uid);
    setChecked((s) => {
      const n = new Set(s);
      const on = !n.has(uid);
      const uids = from >= 0 && to >= 0 ? filtered.slice(Math.min(from, to), Math.max(from, to) + 1).map((o) => o.metadata.uid) : [uid];
      for (const u of uids) on ? n.add(u) : n.delete(u);
      return n;
    });
    anchor.current = uid;
  };
  const clearChecked = () => {
    setChecked(new Set());
    setOnlyChecked(false);
  };
  const toggleFacet = (text: string) =>
    setFacets((s) => {
      const n = new Set(s);
      n.has(text) ? n.delete(text) : n.add(text);
      return n;
    });

  // Selected items stay selected when the search changes; the actions use all of them.
  const selectedItems = useMemo(() => items.filter((o) => checked.has(o.metadata.uid)), [items, checked]);
  const narrowed = !!query.trim() || facets.size > 0 || onlyChecked;

  useEffect(() => {
    if (onlyChecked && !selectedItems.length) setOnlyChecked(false);
  }, [onlyChecked, selectedItems.length]);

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
        {selectedItems.length > 0 && (
          <div className="bulk">
            <span>{selectedItems.length}{tr(" selecionados", " selected")}</span>
            <Button size="sm" variant={onlyChecked ? "primary" : undefined} icon={<ListChecks size={13} />} onClick={() => setOnlyChecked((v) => !v)} title={tr("Mostrar só os itens selecionados", "Show only the selected items")}>
              {onlyChecked ? tr("Mostrar todos", "Show all") : tr("Só selecionados", "Only selected")}
            </Button>
            {selectedItems.some((o) => entryFor(def.ref.kind, o)) && (
              <Button size="sm" icon={<BellRing size={13} />} onClick={async () => {
                try {
                  const r = await changeWatch(ctx, selectedItems.map((o) => entryFor(def.ref.kind, o)!).filter(Boolean));
                  toast("ok", tr(`${r.added.length} adicionados ao monitor de pods`, `${r.added.length} added to the pod monitor`));
                  clearChecked();
                } catch (e) {
                  handleError(e);
                }
              }}>
                {tr("Monitorar", "Monitor")}
              </Button>
            )}
            {["Deployment", "StatefulSet", "DaemonSet"].includes(def.ref.kind) && (
              <Button size="sm" icon={<RotateCcw size={13} />} onClick={() => confirm(tr(`Reiniciar ${selectedItems.length} ${def.title.toLowerCase()}?`, `Restart ${selectedItems.length} ${def.title.toLowerCase()}?`), <>{tr("Os pods são recriados aos poucos:", "The pods are recreated gradually:")} {selectedItems.map((o) => o.metadata.name).join(", ")}</>, async () => { await restartMany(ctx, def.ref, selectedItems); clearChecked(); }, { confirmLabel: tr("Reiniciar", "Restart") })}>
                {tr("Reiniciar rollout", "Restart rollout")}
              </Button>
            )}
            <Button size="sm" variant="danger" icon={<Trash2 size={13} />} onClick={() => confirm(tr(`Excluir ${selectedItems.length} ${def.title.toLowerCase()}?`, `Delete ${selectedItems.length} ${def.title.toLowerCase()}?`), tr("Isso não pode ser desfeito.", "This can't be undone."), async () => { await deleteMany(ctx, def.ref, selectedItems); clearChecked(); }, { danger: true, confirmLabel: tr("Excluir", "Delete") })}>
              {tr("Excluir", "Delete")}
            </Button>
            <IconButton title={tr("Limpar seleção", "Clear selection")} onClick={clearChecked}>
              <X size={14} />
            </IconButton>
          </div>
        )}
      </ViewHeader>
      {facetCounts.length > 0 && (
        <div className="chips facets">
          {facetCounts.map((f) => (
            <button key={f.text} className={`chip facet ${f.tone} ${facets.has(f.text) ? "on" : ""}`} aria-pressed={facets.has(f.text)} onClick={() => toggleFacet(f.text)}>
              <span className="facet-dot" />
              {f.text}
              <b>{f.n}</b>
            </button>
          ))}
          {facets.size > 0 && (
            <button className="chip" onClick={() => setFacets(new Set())}>
              <X size={11} />
              {tr("Limpar filtros", "Clear filters")}
            </button>
          )}
        </div>
      )}
      {error && <div className="banner warn">{error}{tr(" — tentando reconectar…", " — trying to reconnect…")}</div>}
      <div className="table" role="table">
        <div className="thead" style={{ gridTemplateColumns: grid }} role="row">
          <div className="th"><input type="checkbox" checked={allChecked} ref={(el) => { if (el) el.indeterminate = someChecked; }} onChange={toggleAll} aria-label={tr("Selecionar todos", "Select all")} /></div>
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
          <div className="th right">
            <IconButton title={tr("Colunas", "Columns")} onClick={(e) => { e.stopPropagation(); const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setMenu(null); setColMenu(colMenu ? null : { x: r.right - 220, y: r.bottom + 4 }); }}>
              <Columns3 size={14} />
            </IconButton>
          </div>
        </div>
        <div className="tbody" ref={scroller} onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, h: e.currentTarget.clientHeight })}>
          {loading && <div className="table-loading"><Spinner />{tr(" carregando ", " loading ")}{def.title.toLowerCase()}…</div>}
          {!loading && !filtered.length && <Empty title={narrowed ? tr("Nada corresponde à busca", "Nothing matches the search") : tr(`Nenhum item em ${def.title}`, `No items in ${def.title}`)} />}
          <div style={{ height: filtered.length * ROW_H, position: "relative" }}>
            {filtered.slice(start, end).map((o, i) => {
              const sel = detail?.name === o.metadata.name && detail?.namespace === o.metadata.namespace && detail.ref.kind === def.ref.kind;
              return (
                <div
                  key={o.metadata.uid}
                  role="row"
                  className={`tr ${sel ? "sel" : ""} ${checked.has(o.metadata.uid) ? "checked" : ""} ${o.metadata.deletionTimestamp ? "deleting" : ""}`}
                  style={{ gridTemplateColumns: grid, top: (start + i) * ROW_H, height: ROW_H }}
                  onClick={(e) => {
                    // Ctrl/Cmd-click selects the row, Shift-click selects a range, like in a file manager.
                    if (e.ctrlKey || e.metaKey || e.shiftKey) {
                      e.preventDefault();
                      window.getSelection()?.removeAllRanges();
                      toggle(o.metadata.uid, e.shiftKey);
                    } else showDetail(def.ref, o);
                  }}
                  onContextMenu={(e) => { e.preventDefault(); setMenu({ o, x: e.clientX, y: e.clientY }); }}
                >
                  <div className="td" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={checked.has(o.metadata.uid)} onChange={() => {}} onClick={(e) => toggle(o.metadata.uid, e.shiftKey)} aria-label={tr(`Selecionar ${o.metadata.name}`, `Select ${o.metadata.name}`)} />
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
      {colMenu && (
        <div className="menu col-menu" style={{ left: Math.max(8, colMenu.x), top: colMenu.y }} onClick={(e) => e.stopPropagation()}>
          <div className="menu-title">{tr("Colunas visíveis", "Visible columns")}</div>
          {def.columns.map((c) => (
            <label key={c.key} className="menu-item">
              <input type="checkbox" checked={!hidden.has(c.key)} onChange={() => switchColumn(c.key)} />
              {c.title}
            </label>
          ))}
        </div>
      )}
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

const SEARCH_HELP: [string, string][] = [
  ["web", tr("procura em nome, namespace, labels, status, nó, IP, imagem e dono", "looks in name, namespace, labels, status, node, IP, image and owner")],
  ["status:crashloop", tr("só no status (também ns:, name:, node:, ip:, image:, container:, owner:, label:)", "only in the status (also ns:, name:, node:, ip:, image:, container:, owner:, label:)")],
  ["app=web", tr("label com esse valor", "label with this value")],
  ["app!=web", tr("sem esse label", "without this label")],
  ["-status:running", tr("menos na frente exclui", "a minus in front excludes")],
  ['"web 1"', tr("frase exata", "exact phrase")],
  ["/^api-\\d+/", tr("expressão regular", "regular expression")],
];

function ViewHeader({ def, count, total, query, setQuery, children }: { def: ResourceDef; count: number; total?: number; query: string; setQuery: (q: string) => void; children?: React.ReactNode }) {
  const [help, setHelp] = useState(false);
  useEffect(() => {
    if (!help) return;
    const close = () => setHelp(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [help]);
  return (
    <div className="view-head">
      <div>
        <h1>{def.title}</h1>
        <div className="sub mono">{def.ref.group || "core"}/{def.ref.version} · {count}{total != null && total !== count ? `${tr(" de ", " of ")}${total}` : ""}{tr(" itens", " items")}</div>
      </div>
      <div className="spacer" />
      {children}
      <div className="search search-rich">
        <Search size={14} />
        <input
          placeholder={tr("Buscar: texto, status:running, app=web, -ns:kube-system", "Search: text, status:running, app=web, -ns:kube-system")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          spellCheck={false}
        />
        {query && (
          <button className="search-btn" title={tr("Limpar busca", "Clear search")} onClick={() => setQuery("")}>
            <X size={13} />
          </button>
        )}
        <button className={`search-btn ${help ? "on" : ""}`} title={tr("Como buscar", "How to search")} onClick={(e) => { e.stopPropagation(); setHelp((v) => !v); }}>
          <CircleHelp size={13} />
        </button>
        {help && (
          <div className="search-help" onClick={(e) => e.stopPropagation()}>
            <div className="search-help-title">{tr("Todos os termos precisam bater. Clique num exemplo para usar.", "Every term must match. Click an example to use it.")}</div>
            {SEARCH_HELP.map(([q, what]) => (
              <button key={q} className="search-help-row" onClick={() => { setQuery(q); setHelp(false); }}>
                <code>{q}</code>
                <span>{what}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
