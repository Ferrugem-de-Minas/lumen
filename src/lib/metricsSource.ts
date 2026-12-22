import type { MetricsSource } from "../api/types";

export const metricsSource = (m?: Partial<MetricsSource>): MetricsSource => ({ url: "", username: null, password: null, token: null, headers: {}, filter: "", caFile: null, ...m });

export const headersText = (h: Record<string, string>) => Object.entries(h).map(([k, v]) => `${k}: ${v}`).join("\n");

/** "Name: value" lines. */
export function parseHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    const i = l.indexOf(":");
    const name = l.slice(0, i).trim();
    if (i < 1 || !/^[\w!#$%&'*+.^`|~-]+$/.test(name)) throw new Error(`"${l.trim()}" ≠ "Name: value"`);
    out[name] = l.slice(i + 1).trim();
  }
  return out;
}
