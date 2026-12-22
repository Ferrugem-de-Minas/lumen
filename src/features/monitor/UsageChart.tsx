import { locale, tr } from "../../lib/i18n";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { inWindow, nearest, niceScale, timeTicks, valueAt, type UsageSample } from "../../lib/usage";

export type Field = "cpu" | "memory";

export interface ChartSeries {
  key: string;
  label: string;
  /** Categorical color, 1 to 8; it follows the pod, not its position on screen. */
  slot: number;
  samples: UsageSample[];
  /** Limit of the pod, drawn when it is the only line. 0 means none. */
  limit?: number;
}

/** Two looks further apart than this leave a gap in the line (metrics-server didn't answer). */
const GAP_MS = 50_000;
/** How far from the crosshair a point still counts as "at that moment". */
const TOLERANCE_MS = 20_000;

export const seriesColor = (slot: number) => (slot ? `var(--series-${slot})` : "var(--text-3)");

export const clock = (t: number, seconds = false) => new Date(t).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) });

const HOUR = 3_600_000;

/** A tick of the time axis: the day too, when the chart covers several. */
const moment = (t: number, span: number) => (span > 48 * HOUR ? new Date(t).toLocaleDateString(locale, { day: "2-digit", month: "2-digit" }) : clock(t));

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** The path of a line, broken where the data has a gap. */
function linePath(pts: { x: number; y: number; t: number }[], gap = GAP_MS): string {
  let d = "";
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const jump = i === 0 || p.t - pts[i - 1].t > gap;
    d += `${jump ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }
  return d;
}

function areaPath(pts: { x: number; y: number; t: number }[], base: number, gap = GAP_MS): string {
  const runs: (typeof pts)[] = [];
  for (let i = 0; i < pts.length; i++) {
    if (i === 0 || pts[i].t - pts[i - 1].t > gap) runs.push([]);
    runs[runs.length - 1].push(pts[i]);
  }
  return runs
    .filter((r) => r.length > 1)
    .map((r) => `M${r[0].x.toFixed(1)},${base}${r.map((p) => `L${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("")}L${r[r.length - 1].x.toFixed(1)},${base}Z`)
    .join("");
}

/**
 * CPU or memory of the watched pods over time: one line per pod, a crosshair that
 * follows the mouse (or the arrow keys) and a readout with every pod at that moment.
 * `hover` is shared with the other chart, so both show the same moment.
 */
export function UsageChart({
  title,
  icon,
  field,
  series,
  from,
  to,
  fmt,
  hover,
  onHover,
  focus,
  empty,
  gap = GAP_MS,
  tolerance = TOLERANCE_MS,
}: {
  title: string;
  icon: ReactNode;
  field: Field;
  series: ChartSeries[];
  from: number;
  to: number;
  fmt: (n: number) => string;
  hover: number | null;
  onHover: (t: number | null) => void;
  /** Pod highlighted in the legend; the others fade. */
  focus: string | null;
  empty: string;
  gap?: number;
  tolerance?: number;
}) {
  const [box, width] = useWidth<HTMLDivElement>();
  const height = 210;
  const m = { l: 56, r: 14, t: 12, b: 24 };
  const iw = Math.max(10, width - m.l - m.r);
  const ih = height - m.t - m.b;

  const visible = useMemo(() => series.map((s) => ({ ...s, samples: inWindow(s.samples, from, to) })), [series, from, to]);
  const single = visible.length === 1 ? visible[0] : null;
  const limit = single?.limit || 0;
  const peak = Math.max(0, ...visible.flatMap((s) => s.samples.filter((p) => p.t >= from).map((p) => p[field])));
  // The limit only stretches the axis when the line gets near it, so a far limit doesn't flatten the line.
  const { top, step } = niceScale(Math.max(peak, limit && peak > limit * 0.5 ? limit : 0) * 1.08 || (field === "cpu" ? 0.1 : 64 * 1024 ** 2), 4, field === "memory" ? 1024 : 10);
  const x = (t: number) => m.l + ((t - from) / (to - from)) * iw;
  const y = (v: number) => m.t + ih - (Math.min(v, top) / top) * ih;
  const yTicks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const xTicks = timeTicks(from, to, Math.max(2, Math.floor(iw / 90)));

  const times = useMemo(() => [...new Set(visible.flatMap((s) => s.samples.map((p) => p.t)))].filter((t) => t >= from && t <= to).sort((a, b) => a - b), [visible, from, to]);
  const at = hover != null && times.length ? times[nearest(times, hover)] : null;
  const rows = at == null ? [] : visible
    .map((s) => ({ s, v: valueAt(s.samples, at, field, tolerance) }))
    .filter((r): r is { s: (typeof visible)[number]; v: number } => r.v != null)
    .sort((a, b) => b.v - a.v);
  const total = rows.reduce((n, r) => n + r.v, 0);
  const now = visible.reduce((n, s) => n + (s.samples.length && to - s.samples[s.samples.length - 1].t < gap ? s.samples[s.samples.length - 1][field] : 0), 0);
  const hasData = times.length > 0;

  const pick = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    const px = clientX - r.left;
    if (px < m.l - 8 || px > m.l + iw + 8) return onHover(null);
    onHover(from + ((px - m.l) / iw) * (to - from));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!times.length) return;
    const i = at == null ? times.length - 1 : times.indexOf(at);
    if (e.key === "ArrowLeft") onHover(times[Math.max(0, i - (at == null ? 0 : 1))]);
    else if (e.key === "ArrowRight") onHover(times[Math.min(times.length - 1, i + (at == null ? 0 : 1))]);
    else if (e.key === "Escape") onHover(null);
    else return;
    e.preventDefault();
  };
  const tipLeft = at != null ? x(at) : 0;
  const tipRight = tipLeft > m.l + iw / 2;

  return (
    <div className="card usage-chart">
      <div className="row">
        <h3>{icon} {title}</h3>
        <div className="spacer" />
        {hasData && <span className="usage-now"><b className="mono">{fmt(now)}</b> <span className="dim small">{visible.length > 1 ? tr("somando agora", "in total now") : tr("agora", "now")}</span></span>}
      </div>
      <div
        ref={box}
        className="usage-plot"
        tabIndex={hasData ? 0 : -1}
        role="img"
        aria-label={`${title}: ${hasData ? fmt(now) : empty}`}
        onPointerMove={(e) => pick(e.clientX)}
        onPointerLeave={() => onHover(null)}
        onKeyDown={onKey}
        onBlur={() => onHover(null)}
      >
        {width > 0 && (
          <svg width={width} height={height} className="usage-svg">
            <defs>
              {visible.map((s) => (
                <linearGradient key={s.key} id={`g-${field}-${s.slot}`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor={seriesColor(s.slot)} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={seriesColor(s.slot)} stopOpacity={0} />
                </linearGradient>
              ))}
            </defs>
            {yTicks.map((v) => (
              <g key={v}>
                <line x1={m.l} x2={m.l + iw} y1={y(v)} y2={y(v)} className={v ? "grid" : "axis"} />
                <text x={m.l - 8} y={y(v)} dy="0.32em" textAnchor="end" className="tick">{fmt(v)}</text>
              </g>
            ))}
            {xTicks.map((t) => (
              <text key={t} x={x(t)} y={height - 6} textAnchor="middle" className="tick">{moment(t, to - from)}</text>
            ))}
            {hasData && visible.length <= 2 && visible.map((s) => {
              const pts = s.samples.map((p) => ({ t: p.t, x: x(Math.max(from, p.t)), y: y(p[field]) }));
              return <path key={s.key} d={areaPath(pts, m.t + ih, gap)} fill={`url(#g-${field}-${s.slot})`} opacity={focus && focus !== s.key ? 0.2 : 1} />;
            })}
            {limit > 0 && limit <= top && (
              <g>
                <line x1={m.l} x2={m.l + iw} y1={y(limit)} y2={y(limit)} className="limit" />
                <text x={m.l + iw - 4} y={y(limit) - 5} textAnchor="end" className="tick">{tr("limite", "limit")} {fmt(limit)}</text>
              </g>
            )}
            {visible.map((s) => {
              const pts = s.samples.map((p) => ({ t: p.t, x: x(Math.max(from, p.t)), y: y(p[field]) }));
              const dim = focus && focus !== s.key;
              return (
                <path key={s.key} d={linePath(pts, gap)} fill="none" stroke={seriesColor(s.slot)} strokeWidth={focus === s.key ? 2.5 : 2} strokeLinejoin="round" strokeLinecap="round" opacity={dim ? 0.18 : 1} />
              );
            })}
            {at != null && (
              <g>
                <line x1={x(at)} x2={x(at)} y1={m.t} y2={m.t + ih} className="crosshair" />
                {rows.map((r) => <circle key={r.s.key} cx={x(at)} cy={y(r.v)} r={4} fill={seriesColor(r.s.slot)} className="dot" />)}
              </g>
            )}
          </svg>
        )}
        {!hasData && <div className="usage-empty dim small">{empty}</div>}
        {at != null && rows.length > 0 && (
          <div className="usage-tip" style={tipRight ? { right: width - tipLeft + 12 } : { left: tipLeft + 12 }}>
            <div className="dim small">{to - from > 2 * HOUR ? new Date(at).toLocaleString(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : clock(at, true)}</div>
            {rows.slice(0, 8).map((r) => (
              <div key={r.s.key} className="usage-tip-row">
                <span className="key" style={{ background: seriesColor(r.s.slot) }} />
                <b className="mono">{fmt(r.v)}</b>
                <span className="dim clip">{r.s.label}</span>
              </div>
            ))}
            {rows.length > 8 && <div className="dim small">{tr(`+${rows.length - 8} pods`, `+${rows.length - 8} pods`)}</div>}
            {rows.length > 1 && (
              <div className="usage-tip-row total">
                <span className="key" />
                <b className="mono">{fmt(total)}</b>
                <span className="dim">{tr("total", "total")}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** A small line of one pod, for its card. Tells the moment under the mouse to `onHover`. */
export function Sparkline({ samples, field, from, to, slot, max, onHover }: { samples: UsageSample[]; field: Field; from: number; to: number; slot: number; max: number; onHover: (s: UsageSample | null) => void }) {
  const [box, width] = useWidth<HTMLDivElement>();
  const [at, setAtState] = useState<UsageSample | null>(null);
  const setAt = (s: UsageSample | null) => {
    setAtState(s);
    onHover(s);
  };
  const height = 30;
  const pts = useMemo(() => inWindow(samples, from, to), [samples, from, to]);
  const top = Math.max(max, ...pts.map((p) => p[field])) * 1.1 || 1;
  const x = (t: number) => ((Math.max(from, t) - from) / (to - from)) * width;
  const y = (v: number) => 2 + (height - 4) * (1 - v / top);
  const xy = pts.map((p) => ({ t: p.t, x: x(p.t), y: y(p[field]) }));

  const pick = (clientX: number) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || !pts.length) return;
    const t = from + ((clientX - r.left) / r.width) * (to - from);
    setAt(pts[nearest(pts.map((p) => p.t), t)]);
  };
  return (
    <div ref={box} className="sparkline" onPointerMove={(e) => pick(e.clientX)} onPointerLeave={() => setAt(null)}>
      {width > 0 && pts.length > 0 && (
        <svg width={width} height={height}>
          <path d={areaPath(xy, height)} fill={seriesColor(slot)} opacity={0.14} />
          <path d={linePath(xy)} fill="none" stroke={seriesColor(slot)} strokeWidth={1.5} strokeLinejoin="round" />
          {at && <line x1={x(at.t)} x2={x(at.t)} y1={0} y2={height} className="crosshair" />}
          {at && <circle cx={x(at.t)} cy={y(at[field])} r={3} fill={seriesColor(slot)} className="dot" />}
        </svg>
      )}
    </div>
  );
}
