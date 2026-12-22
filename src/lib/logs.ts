/** Pure helpers of the log tabs, so they can be tested without the app. */

/** Basic ANSI colors, dropped from the lines. */
export const ANSI = /\x1b\[[0-9;]*m/g;

export interface LogLine {
  text: string;
  /** Milliseconds since 1970. */
  at: number;
  /** Position in the list of "pod/container". */
  from: number;
}

/** Common log levels, as a CSS class. */
export function level(line: string): string {
  if (/\b(ERROR|ERR|FATAL|PANIC|error|fatal)\b/.test(line)) return "lv-err";
  if (/\b(WARN|WARNING|warn)\b/.test(line)) return "lv-warn";
  if (/\b(DEBUG|TRACE|debug)\b/.test(line)) return "lv-dbg";
  return "";
}

/** Adds lines keeping the order of time: a slower pod may bring lines older than the last ones. */
export function mergeLines(all: LogLine[], more: LogLine[], max: number): LogLine[] {
  if (!more.length) return all;
  const first = more.reduce((m, l) => Math.min(m, l.at), Infinity);
  let keep = all.length;
  while (keep > 0 && all[keep - 1].at > first) keep--;
  // Sorting is stable, so lines of the same moment stay in the order they came.
  const out = [...all.slice(0, keep), ...[...all.slice(keep), ...more].sort((a, b) => a.at - b.at)];
  return out.length > max ? out.slice(-max) : out;
}

/** Restarts of a container and whether it has logs now, or null when it doesn't. */
export function containerRun(pod: any, container: string): { restarts: number; running: boolean } | null {
  const all = [...(pod?.status?.initContainerStatuses ?? []), ...(pod?.status?.containerStatuses ?? [])];
  const s = all.find((c: any) => c.name === container);
  if (!s?.state?.running && !s?.state?.terminated) return null;
  return { restarts: s.restartCount ?? 0, running: !!s.state.running };
}
