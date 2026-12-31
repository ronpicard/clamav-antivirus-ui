import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { X, type LucideIcon } from "lucide-react";
import type { TerminalLogEntry } from "../lib/types";

export function Button({
  tone = "plain",
  icon: Icon,
  busy,
  small,
  children,
  disabled,
  ...rest
}: {
  tone?: "plain" | "primary" | "danger" | "quiet";
  icon?: LucideIcon;
  busy?: boolean;
  small?: boolean;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={`button button-${tone}${small ? " button-small" : ""}`}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <Spinner /> : Icon && <Icon size={small ? 14 : 16} aria-hidden />}
      {children}
    </button>
  );
}

export const Spinner = () => <span className="spinner" aria-hidden />;

export function Switch({
  checked,
  busy,
  disabled,
  onChange,
  label,
}: {
  checked: boolean;
  busy?: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-busy={busy || undefined}
      className="switch"
      disabled={disabled || busy}
      onClick={() => onChange(!checked)}
    >
      <span>{busy && <Spinner />}</span>
    </button>
  );
}

/** A titled block of page content. */
export function Section({
  title,
  description,
  actions,
  children,
}: {
  title?: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="section">
      {(title || actions) && (
        <header className="section-head">
          <div>
            {title && <h2>{title}</h2>}
            {description && <p className="muted">{description}</p>}
          </div>
          {actions && <div className="actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export const Card = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <div className={`card ${className}`}>{children}</div>
);

/** One line of a card: icon, title with a description, and a control on the right. */
export function Row({
  icon: Icon,
  tone = "neutral",
  title,
  children,
  control,
}: {
  icon?: LucideIcon;
  tone?: "ok" | "warn" | "danger" | "neutral";
  title: ReactNode;
  children?: ReactNode;
  control?: ReactNode;
}) {
  return (
    <div className="row">
      {Icon && (
        <span className={`row-icon tone-${tone}`} aria-hidden>
          <Icon size={18} strokeWidth={1.9} />
        </span>
      )}
      <div className="row-text">
        <strong>{title}</strong>
        {children && <div className="muted">{children}</div>}
      </div>
      {control && <div className="row-control">{control}</div>}
    </div>
  );
}

export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon size={26} strokeWidth={1.6} aria-hidden />
      <strong>{title}</strong>
      {children && <p className="muted">{children}</p>}
    </div>
  );
}

export function Notice({ tone, children }: { tone: "warn" | "danger" | "info"; children: ReactNode }) {
  return (
    <div className={`notice notice-${tone}`} role={tone === "danger" ? "alert" : "status"}>
      {children}
    </div>
  );
}

export function Tabs<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (id: T) => void;
}) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.id} type="button" aria-pressed={option.id === value} onClick={() => onChange(option.id)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="muted">{hint}</span>}
    </label>
  );
}

export function Dialog({
  title,
  onClose,
  footer,
  children,
}: {
  title: string;
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>
      <div className="dialog-body">{children}</div>
      <footer>{footer}</footer>
    </dialog>
  );
}

/** What the app ran on the user's behalf, for people who want to know or need to report a problem. */
export function CommandLog({ logs }: { logs: TerminalLogEntry[] }) {
  return (
    <details className="disclosure">
      <summary>Show {logs.length === 1 ? "the command" : `the ${logs.length} commands`} and output</summary>
      {logs.map((log, index) => (
        <pre key={index} className="output">
          {[`$ ${log.argv?.join(" ") || log.label || ""}`, log.stdout, log.stderr, `(exit ${log.code ?? "unknown"})`]
            .map((part) => part?.trim())
            .filter(Boolean)
            .join("\n")}
        </pre>
      ))}
    </details>
  );
}
