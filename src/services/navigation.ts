import { setState } from "../state/store";
import type { KObject, ResourceRef } from "../api/types";

export function navigate(view: string, customRef: ResourceRef | null = null) {
  setState({ view, customRef, detail: null });
}

export function showDetail(ref: ResourceRef, o: KObject) {
  setState({ detail: { ref, namespace: o.metadata.namespace, name: o.metadata.name } });
}

export function setNamespaces(ctx: string, namespaces: string[]) {
  setState((s) => ({ selectedNs: { ...s.selectedNs, [ctx]: namespaces } }));
}
