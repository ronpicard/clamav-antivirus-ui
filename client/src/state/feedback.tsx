import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { CircleAlert, CircleCheck, X } from "lucide-react";
import { ApiError, errorText } from "../lib/api";
import type { TerminalLogEntry } from "../lib/types";
import { Button, CommandLog, Dialog } from "../ui/ui";

type Toast = {
  id: number;
  tone: "ok" | "error";
  text: string;
  logs?: TerminalLogEntry[];
  action?: { label: string; run: () => void };
};
type Question = { title: string; body: ReactNode; confirm: string; danger?: boolean };

type Feedback = {
  notify: (text: string, options?: Omit<Toast, "id" | "text" | "tone">) => void;
  /** Report a failure, including the output of the commands behind it. */
  fail: (error: unknown, options?: Pick<Toast, "action">) => void;
  confirm: (question: Question) => Promise<boolean>;
};

const FeedbackContext = createContext<Feedback>(null!);
export const useFeedback = () => useContext(FeedbackContext);

const TOAST_MS = 6000;

function ToastCard({ toast, onClose }: { toast: Toast; onClose: () => void }) {
  // Errors stay until dismissed: they may need reading, copying or acting on.
  useEffect(() => {
    if (toast.tone === "error") return;
    const timer = setTimeout(onClose, TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast.tone, onClose]);
  const Icon = toast.tone === "ok" ? CircleCheck : CircleAlert;
  return (
    <div className={`toast toast-${toast.tone}`} role={toast.tone === "ok" ? "status" : "alert"}>
      <Icon size={18} aria-hidden />
      <div className="toast-body">
        <p>{toast.text}</p>
        {toast.action && (
          <button
            type="button"
            className="link"
            onClick={() => {
              toast.action?.run();
              onClose();
            }}
          >
            {toast.action.label}
          </button>
        )}
        {!!toast.logs?.length && <CommandLog logs={toast.logs} />}
      </div>
      <button type="button" className="icon-button" aria-label="Dismiss" onClick={onClose}>
        <X size={16} aria-hidden />
      </button>
    </div>
  );
}

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [question, setQuestion] = useState<Question | null>(null);
  const answer = useRef<(yes: boolean) => void>(() => {});
  const nextId = useRef(0);

  const push = useCallback((toast: Omit<Toast, "id">) => {
    setToasts((current) => [...current.filter((t) => t.text !== toast.text), { ...toast, id: nextId.current++ }].slice(-3));
  }, []);
  const notify = useCallback<Feedback["notify"]>((text, options) => push({ tone: "ok", text, ...options }), [push]);
  const fail = useCallback<Feedback["fail"]>(
    (error, options) => {
      const logs = error instanceof ApiError ? (error.reply?.terminalLogs as TerminalLogEntry[] | undefined) : undefined;
      push({ tone: "error", text: errorText(error), logs, ...options });
    },
    [push],
  );
  const confirm = useCallback<Feedback["confirm"]>(
    (next) =>
      new Promise((resolve) => {
        answer.current = resolve;
        setQuestion(next);
      }),
    [],
  );
  const reply = (yes: boolean) => {
    answer.current(yes);
    setQuestion(null);
  };
  const [value] = useState({ notify, fail, confirm });

  return (
    <FeedbackContext.Provider value={value}>
      {children}
      <div className="toasts">
        {toasts.map((toast) => (
          <ToastCard
            key={toast.id}
            toast={toast}
            onClose={() => setToasts((current) => current.filter((t) => t.id !== toast.id))}
          />
        ))}
      </div>
      {question && (
        <Dialog
          title={question.title}
          onClose={() => reply(false)}
          footer={
            <>
              <Button onClick={() => reply(false)}>Cancel</Button>
              <Button tone={question.danger ? "danger" : "primary"} onClick={() => reply(true)}>
                {question.confirm}
              </Button>
            </>
          }
        >
          <div className="prose">{question.body}</div>
        </Dialog>
      )}
    </FeedbackContext.Provider>
  );
}
