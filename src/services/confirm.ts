import type { ReactNode } from "react";
import { setState } from "../state/store";

export function confirm(title: string, body: ReactNode, onConfirm: () => Promise<void> | void, opts: { danger?: boolean; confirmLabel?: string } = {}) {
  setState({ modal: { kind: "confirm", payload: { title, body, onConfirm, ...opts } } });
}
