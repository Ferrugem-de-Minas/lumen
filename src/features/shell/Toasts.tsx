import { CheckCircle2, Info, TriangleAlert, XCircle } from "lucide-react";
import { setState, useStore } from "../../state/store";

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`} onClick={() => setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) }))}>
          {t.tone === "ok" ? <CheckCircle2 size={16} /> : t.tone === "bad" ? <XCircle size={16} /> : t.tone === "warn" ? <TriangleAlert size={16} /> : <Info size={16} />}
          <div>
            <div className="toast-title">{t.title}</div>
            {t.body && <div className="toast-body">{t.body}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}
