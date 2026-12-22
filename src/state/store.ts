import { useRef, useSyncExternalStore } from "react";
import type { ClusterStatus, ContextInfo, DiscoveredResource, ForwardInfo, KObject, PromptMsg, ResourceRef, Settings, SsoStatus, Usage, WorkloadRef } from "../api/types";
import type { PodAlert } from "../lib/monitor";
import type { UsageHistory } from "../lib/usage";

export type DockTab =
  | { id: string; kind: "terminal"; title: string; ctx: string | null; mode: "pod" | "node" | "local"; target: { namespace?: string; pod?: string; container?: string; node?: string } }
  | { id: string; kind: "logs"; title: string; ctx: string; namespace: string; pod: string; containers: string[]; container: string; workload?: WorkloadRef }
  | { id: string; kind: "files"; title: string; ctx: string; namespace: string; pod: string; containers: string[]; container: string }
  | { id: string; kind: "edit"; title: string; ctx: string; ref: ResourceRef; namespace?: string; name: string }
  | { id: string; kind: "create"; title: string; ctx: string; initial?: string };

export interface Detail {
  ref: ResourceRef;
  namespace?: string;
  name: string;
}

export interface Toast {
  id: number;
  tone: "ok" | "bad" | "info" | "warn";
  title: string;
  body?: string;
}

/** What the pod monitor sees in one namespace of one cluster. */
export interface MonitorNs {
  pods: KObject[];
  usage: Record<string, Usage> | null;
  metricsError: string | null;
  loading: boolean;
  error: string | null;
}

export interface MonitorAlert extends PodAlert {
  id: number;
  at: number;
  ctx: string;
}

export interface State {
  ready: boolean;
  settings: Settings | null;
  contexts: ContextInfo[];
  statuses: Record<string, ClusterStatus>;
  sso: Record<string, SsoStatus>;
  active: string | null;
  view: string;
  customRef: ResourceRef | null;
  namespaces: Record<string, string[]>;
  selectedNs: Record<string, string[]>;
  apiResources: Record<string, DiscoveredResource[]>;
  detail: Detail | null;
  dock: { open: boolean; height: number; tabs: DockTab[]; active: string | null };
  forwards: ForwardInfo[];
  toasts: Toast[];
  /** cluster -> namespace -> pods being watched by the pod monitor. */
  monitor: Record<string, Record<string, MonitorNs>>;
  /** CPU and memory of the watched pods over time, by cluster. */
  usageHistory: Record<string, UsageHistory>;
  alerts: MonitorAlert[];
  unseenAlerts: Record<string, number>;
  /** Login programs waiting for an answer. */
  prompts: PromptMsg[];
  palette: boolean;
  modal: null | { kind: string; payload?: any };
}

const initial: State = {
  ready: false,
  settings: null,
  contexts: [],
  statuses: {},
  sso: {},
  active: null,
  view: "catalog",
  customRef: null,
  namespaces: {},
  selectedNs: {},
  apiResources: {},
  detail: null,
  dock: { open: false, height: 320, tabs: [], active: null },
  forwards: [],
  toasts: [],
  monitor: {},
  usageHistory: {},
  alerts: [],
  unseenAlerts: {},
  prompts: [],
  palette: false,
  modal: null,
};

let state: State = initial;
const subs = new Set<() => void>();

export function getState() {
  return state;
}

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...p };
  subs.forEach((f) => f());
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.is((a as any)[k], (b as any)[k]));
}

function subscribe(cb: () => void) {
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
}

/**
 * Seletor sobre o estado global. Seletores podem devolver arrays/objetos novos
 * (ex.: `s.x ?? []`); o resultado é reaproveitado enquanto for igual (rasamente),
 * o que o useSyncExternalStore exige para não entrar em laço de renderização.
 */
export function useStore<T>(sel: (s: State) => T): T {
  const last = useRef<{ has: boolean; val: T }>({ has: false, val: undefined as T });
  const get = () => {
    const v = sel(state);
    if (last.current.has && shallowEqual(v, last.current.val)) return last.current.val;
    last.current = { has: true, val: v };
    return v;
  };
  return useSyncExternalStore(subscribe, get);
}

let toastId = 1;
export function toast(tone: Toast["tone"], title: string, body?: string) {
  const id = toastId++;
  setState((s) => ({ toasts: [...s.toasts, { id, tone, title, body }] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), tone === "bad" ? 9000 : 4500);
}

export function openDockTab(tab: DockTab) {
  setState((s) => ({ dock: { ...s.dock, open: true, tabs: [...s.dock.tabs, tab], active: tab.id } }));
}

export function closeDockTab(id: string) {
  setState((s) => {
    const tabs = s.dock.tabs.filter((t) => t.id !== id);
    const active = s.dock.active === id ? tabs[tabs.length - 1]?.id ?? null : s.dock.active;
    return { dock: { ...s.dock, tabs, active, open: tabs.length > 0 && s.dock.open } };
  });
}

export function newId() {
  return Math.random().toString(36).slice(2, 10);
}

export function contextLabel(c: ContextInfo | undefined) {
  if (!c) return "";
  return c.alias || c.name;
}
