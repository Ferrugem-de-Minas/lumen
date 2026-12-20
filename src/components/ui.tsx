import { tr } from "../lib/i18n";
import { ReactNode, useEffect, useRef } from "react";
import type { Tone } from "../lib/status";
import { X } from "lucide-react";

export function Badge({ tone = "muted", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`badge ${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Button({
  children, onClick, variant = "default", size = "md", disabled, title, icon, type = "button", busy,
}: {
  children?: ReactNode; onClick?: () => void; variant?: "default" | "primary" | "danger" | "ghost"; size?: "sm" | "md";
  disabled?: boolean; title?: string; icon?: ReactNode; type?: "button" | "submit"; busy?: boolean;
}) {
  return (
    <button type={type} className={`btn ${variant} ${size}`} onClick={onClick} disabled={disabled || busy} title={title} aria-busy={busy}>
      {busy ? <Spinner small /> : icon}
      {children && <span>{children}</span>}
    </button>
  );
}

export function IconButton({ children, onClick, title, active, danger }: { children: ReactNode; onClick?: (e: React.MouseEvent) => void; title: string; active?: boolean; danger?: boolean }) {
  return (
    <button type="button" className={`icon-btn ${active ? "active" : ""} ${danger ? "danger" : ""}`} onClick={onClick} title={title} aria-label={title}>
      {children}
    </button>
  );
}

export function Spinner({ small }: { small?: boolean }) {
  return <span className={`spinner ${small ? "small" : ""}`} aria-label={tr("carregando", "loading")} />;
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <div className="empty-title">{title}</div>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

export function Modal({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    ref.current?.querySelector<HTMLElement>("input,textarea,select,button.primary")?.focus();
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""}`} ref={ref} role="dialog" aria-modal="true">
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          <IconButton title={tr("Fechar", "Close")} onClick={onClose}><X size={16} /></IconButton>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { id: T; label: ReactNode }[] }) {
  return (
    <div className="tabs" role="tablist">
      {items.map((i) => (
        <button key={i.id} role="tab" aria-selected={value === i.id} className={`tab ${value === i.id ? "on" : ""}`} onClick={() => onChange(i.id)}>
          {i.label}
        </button>
      ))}
    </div>
  );
}

export function KV({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="kv">
      <div className="kv-k">{k}</div>
      <div className="kv-v">{children}</div>
    </div>
  );
}

export function Meter({ label, value, max, fmt, secondary }: { label: string; value: number; max: number; fmt: (n: number) => string; secondary?: { label: string; value: number }[] }) {
  const p = max ? Math.min(100, (value / max) * 100) : 0;
  const tone = p > 90 ? "bad" : p > 70 ? "warn" : "ok";
  return (
    <div className="meter">
      <div className="meter-head">
        <span>{label}</span>
        <span className="mono">{fmt(value)} <span className="dim">/ {fmt(max)}</span></span>
      </div>
      <div className="meter-track">
        <div className={`meter-fill ${tone}`} style={{ width: `${p}%` }} />
        {secondary?.map((s) => (
          <div key={s.label} className="meter-mark" style={{ left: `${max ? Math.min(100, (s.value / max) * 100) : 0}%` }} title={`${s.label}: ${fmt(s.value)}`} />
        ))}
      </div>
      {secondary && (
        <div className="meter-legend">
          {secondary.map((s) => (
            <span key={s.label}><i className="mark" /> {s.label} <span className="mono">{fmt(s.value)}</span></span>
          ))}
        </div>
      )}
    </div>
  );
}
