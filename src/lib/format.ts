import { locale } from "./i18n";
export function age(ts?: string): string {
  if (!ts) return "—";
  const s = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h${m % 60 ? `${m % 60}m` : ""}`;
  const d = Math.floor(h / 24);
  if (d < 365) return `${d}d${h % 24 && d < 10 ? `${h % 24}h` : ""}`;
  return `${Math.floor(d / 365)}a${d % 365 ? `${Math.floor((d % 365))}d` : ""}`;
}

export function ageSeconds(ts?: string): number {
  return ts ? (Date.now() - new Date(ts).getTime()) / 1000 : 0;
}

export function bytes(n: number | null | undefined, digits = 1): string {
  if (n == null || isNaN(n)) return "—";
  const u = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : digits)} ${u[i]}`;
}

export function cores(n: number | null | undefined): string {
  if (n == null || isNaN(n)) return "—";
  if (n < 1) return `${Math.round(n * 1000)}m`;
  return `${n.toFixed(2).replace(/\.?0+$/, "")}`;
}

export function pct(a: number, b: number): number {
  if (!b) return 0;
  return Math.min(100, Math.max(0, (a / b) * 100));
}

export function cpuCores(q?: string): number {
  if (!q) return 0;
  if (q.endsWith("n")) return parseFloat(q) / 1e9;
  if (q.endsWith("u")) return parseFloat(q) / 1e6;
  if (q.endsWith("m")) return parseFloat(q) / 1e3;
  return parseFloat(q) || 0;
}

export function memBytes(q?: string): number {
  if (!q) return 0;
  const units: Record<string, number> = {
    Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5, Ei: 1024 ** 6,
    k: 1e3, K: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18,
  };
  const m = q.match(/^([0-9.eE+-]+)([a-zA-Z]*)$/);
  if (!m) return 0;
  return parseFloat(m[1]) * (units[m[2]] ?? 1);
}

export function shortTime(ts?: string | number | null): string {
  if (!ts) return "—";
  const d = typeof ts === "number" ? new Date(ts * 1000) : new Date(ts);
  return d.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
}

export function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}
