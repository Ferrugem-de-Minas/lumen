import { useMemo, useState } from "react";
import { Coins, HardDrive, MoonStar, Server, SlidersHorizontal } from "lucide-react";
import { checkPrices, costs, DEFAULT_PRICES, money, type CostRow } from "../../lib/cost";
import { errMessage } from "../../api/gateway";
import { bytes, cores } from "../../lib/format";
import { tr } from "../../lib/i18n";
import { loadCosts } from "../../services/costs";
import { saveSettings } from "../../services/clusters";
import { setNamespaces, showDetail } from "../../services/navigation";
import { usePoll } from "../../services/useWatch";
import { toast, useStore } from "../../state/store";
import { Button, Empty, Field, Modal, Spinner, Tabs } from "../../components/ui";
import { defForKind } from "../resources/catalog";
import type { CostPrices } from "../../api/types";

const GRID = { gridTemplateColumns: "1.5fr 60px 150px 170px 90px 120px 130px" };
const NONE: string[] = [];

export function CostsView() {
  const ctx = useStore((s) => s.active)!;
  const sel = useStore((s) => s.selectedNs[ctx] ?? NONE);
  const saved = useStore((s) => s.settings?.contextPrices[ctx]);
  const prices = saved ?? DEFAULT_PRICES;
  const only = sel.length === 1 ? sel[0] : null;
  const { data, error } = usePoll(() => loadCosts(ctx, only), 60_000, [ctx, only]);
  const [by, setBy] = useState<"namespace" | "workload">("namespace");
  const [editing, setEditing] = useState(false);
  const all = useMemo(() => data && costs(data, prices, by), [data, prices, by]);
  if (error && !data) return <Empty icon={<Coins size={28} />} title={tr("Não consegui calcular os custos", "Couldn't work out the costs")}>{error}</Empty>;
  if (!data || !all) return <div className="pad"><Spinner /></div>;
  const rows = all.rows.filter((r) => !sel.length || sel.includes(r.namespace));
  const show = (v: number) => money(v, prices.currency);
  const waste = rows.some((r) => r.waste != null) ? rows.reduce((a, r) => a + (r.waste ?? 0), 0) : null;
  const open = (r: CostRow) => {
    if (r.kind === "Namespace") {
      setNamespaces(ctx, [r.namespace]);
      setBy("workload");
      return;
    }
    const def = defForKind(r.kind);
    if (def) showDetail(def.ref, { metadata: { name: r.name, namespace: r.namespace, uid: "" } });
  };
  return (
    <div className="view">
      <div className="view-head">
        <div>
          <h1>{tr("Custos", "Costs")}</h1>
          <div className="sub">{tr("Estimativa por mês, com o que está rodando agora", "Estimate per month, with what is running now")}{!saved && tr(" · preços de exemplo", " · example prices")}</div>
        </div>
        <div className="spacer" />
        <Button size="sm" icon={<SlidersHorizontal size={13} />} onClick={() => setEditing(true)}>{tr("Preços", "Prices")}</Button>
      </div>
      <div className="stat-grid costs-stats">
        <Stat icon={<Coins size={18} />} label={sel.length ? tr("Nos namespaces escolhidos", "In the chosen namespaces") : tr("Reservado ou em uso", "Reserved or in use")} value={show(rows.reduce((a, r) => a + r.cost, 0))} />
        {waste != null && <Stat icon={<HardDrive size={18} />} label={tr("Reservado e sem uso agora", "Reserved and not used now")} value={show(waste)} />}
        {all.nodes != null && <Stat icon={<Server size={18} />} label={tr("Nós do cluster", "Cluster nodes")} value={show(all.nodes)} />}
        {all.idle != null && <Stat icon={<MoonStar size={18} />} label={tr("Nós: ninguém reservou nem usa", "Nodes: nobody reserved or uses")} value={show(all.idle)} />}
      </div>
      {!data.usage && <div className="banner info">{tr("Sem metrics-server: o custo conta só o que foi reservado, e não dá para saber o que sobra.", "Without metrics-server: the cost counts only what was reserved, and there is no way to know what is left over.")}</div>}
      <Tabs value={by} onChange={setBy} items={[{ id: "namespace", label: "Namespaces" }, { id: "workload", label: "Workloads" }]} />
      <div className="table simple">
        <div className="thead" style={GRID}>
          {[tr("Nome", "Name"), "Pods", "CPU", tr("Memória", "Memory"), tr("Disco", "Disk"), tr("Por mês", "Per month"), tr("Sem uso agora", "Not used now")].map((h) => <div key={h} className="th">{h}</div>)}
        </div>
        <div className="tbody static">
          {rows.map((r) => (
            <div key={r.key} className="tr static" style={GRID} onClick={() => open(r)}>
              <div className="td name-cell"><span className="clip">{r.name}</span>{by === "workload" && <span className="dim small cost-of">{r.kind} · {r.namespace}</span>}</div>
              <div className="td mono">{r.pods || "—"}</div>
              <div className="td mono small" title={tr("em uso / reservado", "in use / reserved")}>{r.pods ? `${r.used ? cores(r.used.cpu) : "—"} / ${cores(r.cpu)}` : "—"}</div>
              <div className="td mono small" title={tr("em uso / reservado", "in use / reserved")}>{r.pods ? `${r.used ? bytes(r.used.memory, 0) : "—"} / ${bytes(r.memory, 0)}` : "—"}</div>
              <div className="td mono small">{r.storage ? bytes(r.storage, 0) : "—"}</div>
              <div className="td mono">{show(r.cost)}</div>
              <div className="td mono dim">{r.waste == null ? "—" : show(r.waste)}</div>
            </div>
          ))}
          {!rows.length && <Empty title={tr("Nada rodando aqui", "Nothing running here")} />}
        </div>
      </div>
      {editing && <Prices ctx={ctx} prices={prices} onClose={() => setEditing(false)} />}
    </div>
  );
}

function Prices({ ctx, prices, onClose }: { ctx: string; prices: CostPrices; onClose: () => void }) {
  const [currency, setCurrency] = useState(prices.currency);
  const [v, setV] = useState({ cpu: String(prices.cpu), memory: String(prices.memory), storage: String(prices.storage) });
  const save = async (p: CostPrices | null) => {
    try {
      const ok = p && checkPrices(p);
      await saveSettings((s) => {
        if (ok) s.contextPrices[ctx] = ok;
        else delete s.contextPrices[ctx];
      });
      onClose();
    } catch (e) {
      toast("bad", tr("Não consegui salvar", "Couldn't save"), errMessage(e));
    }
  };
  const num = (s: string) => (s.trim() ? Number(s.replace(",", ".")) : NaN);
  const field = (k: keyof typeof v, label: string) => <Field label={label}><input className="input" inputMode="decimal" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>;
  return (
    <Modal title={tr("Preços deste cluster", "Prices of this cluster")} onClose={onClose}
      footer={<><Button variant="ghost" onClick={() => save(null)}>{tr("Voltar aos de exemplo", "Back to the example ones")}</Button><div className="spacer" /><Button variant="ghost" onClick={onClose}>{tr("Cancelar", "Cancel")}</Button><Button variant="primary" onClick={() => save({ currency, cpu: num(v.cpu), memory: num(v.memory), storage: num(v.storage) })}>{tr("Salvar", "Save")}</Button></>}>
      <div className="form-grid">
        <div className="small dim">{tr("Por mês. Os de exemplo são os do OpenCost: Google Cloud sob demanda em us-central1. Em servidores seus, divida o que eles custam por mês pelos núcleos e pela memória.", "Per month. The example ones are those of OpenCost: Google Cloud on demand in us-central1. On your own servers, divide what they cost a month by their cores and memory.")}</div>
        <Field label={tr("Moeda", "Currency")}><input className="input" value={currency} maxLength={3} placeholder="USD" onChange={(e) => setCurrency(e.target.value)} /></Field>
        {field("cpu", tr("Um núcleo (vCPU)", "One core (vCPU)"))}
        {field("memory", tr("Um GiB de memória", "One GiB of memory"))}
        {field("storage", tr("Um GiB de disco", "One GiB of disk"))}
      </div>
    </Modal>
  );
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="stat">
      <div className="stat-icon">{icon}</div>
      <div><div className="stat-label">{label}</div><div className="stat-value">{value}</div></div>
    </div>
  );
}
