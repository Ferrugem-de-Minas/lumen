import { tr } from "../../lib/i18n";
import { useMemo, useState } from "react";
import { Cpu, MemoryStick } from "lucide-react";
import { api } from "../../api";
import type { HistoryTarget } from "../../api/types";
import { bytes, cores } from "../../lib/format";
import { usePoll } from "../../services/useWatch";
import { setState, useStore } from "../../state/store";
import { UsageChart, type ChartSeries } from "../monitor/UsageChart";
import { Button } from "../../components/ui";

const RANGES = [
  { id: "1h", secs: 3600 },
  { id: "6h", secs: 6 * 3600 },
  { id: "24h", secs: 24 * 3600 },
  { id: "7d", secs: 7 * 86400 },
];

/** CPU and memory over time, from the Prometheus of the cluster. Without one, `offer` explains how to get it. */
export function UsageHistory({ ctx, target, offer }: { ctx: string; target: HistoryTarget; offer?: boolean }) {
  const source = useStore((s) => s.settings?.contextMetrics?.[ctx]);
  const [range, setRange] = useState(RANGES[0]);
  const [hover, setHover] = useState<number | null>(null);
  const { data, error } = usePoll(
    source ? async () => ({ at: Date.now(), secs: range.secs, series: await api.history(ctx, target, range.secs) }) : null,
    60_000,
    [ctx, JSON.stringify(target), range.secs, JSON.stringify(source)],
  );
  const series = useMemo<ChartSeries[]>(
    () => (data?.series ?? []).map((s, i) => ({ key: s.name, label: s.name || tr("uso", "usage"), slot: i < 8 ? i + 1 : 0, samples: s.samples })),
    [data],
  );
  if (!source) {
    if (!offer) return null;
    return (
      <div className="card row gap6 small">
        <span className="dim">{tr("Ligue um Prometheus (do cluster, Mimir, Grafana Cloud…) para ver o histórico de CPU e memória.", "Connect a Prometheus (in the cluster, Mimir, Grafana Cloud…) to see the CPU and memory history.")}</span>
        <div className="spacer" />
        <Button size="sm" onClick={() => setState({ modal: { kind: "cluster-settings", payload: { id: ctx } } })}>{tr("Configurar", "Set up")}</Button>
      </div>
    );
  }
  const secs = data?.secs ?? range.secs;
  const to = data?.at ?? Date.now();
  const step = Math.max(15, secs / 240) * 1000;
  const empty = error ?? (data ? tr("O Prometheus não tem dados disto neste período", "The Prometheus has no data about this in this period") : tr("carregando…", "loading…"));
  const chart = { series, from: to - secs * 1000, to, hover, onHover: setHover, focus: null, empty, gap: step * 4, tolerance: step * 1.5 };
  return (
    <div className="usage-history">
      <div className="row gap6">
        <h3>{tr("Histórico", "History")}</h3>
        <div className="spacer" />
        {RANGES.map((r) => <Button key={r.id} size="sm" variant={r.id === range.id ? "primary" : "ghost"} onClick={() => setRange(r)}>{r.id}</Button>)}
      </div>
      <div className="usage-charts history-charts">
        <UsageChart title="CPU" icon={<Cpu size={14} />} field="cpu" fmt={cores} {...chart} />
        <UsageChart title={tr("Memória", "Memory")} icon={<MemoryStick size={14} />} field="memory" fmt={(n) => bytes(n, 1)} {...chart} />
      </div>
    </div>
  );
}
