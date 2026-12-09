import {
    createContext,
    useCallback,
    useContext,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from "react";

import type { GatewayState } from "./api";
import { IconAlert, IconCheck, IconInfo, IconX } from "./icons";

/* ─── Layout bits ────────────────────────────────────────── */

export function PageHead({ title, sub }: { title: string; sub?: string; }) {
    return (
        <header className="page-head">
            <h1 className="page-head__title">{title}</h1>
            {sub && <p className="page-head__sub">{sub}</p>}
        </header>
    );
}

export function Section({
    title,
    action,
    children,
}: {
    title: string;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <section className="section">
            <div className="section__head">
                <h2 className="section__title">{title}</h2>
                {action}
            </div>
            {children}
        </section>
    );
}

export function Empty({ icon, title, hint }: { icon: ReactNode; title: string; hint?: string; }) {
    return (
        <div className="empty">
            <div className="empty__icon">{icon}</div>
            <p className="empty__title">{title}</p>
            {hint && <p className="empty__hint">{hint}</p>}
        </div>
    );
}

export function Banner({
    tone = "info",
    children,
}: {
    tone?: "info" | "warn";
    children: ReactNode;
}) {
    return (
        <div className={`banner banner--${tone}`}>
            {tone === "warn" ? <IconAlert size={15} /> : <IconInfo size={15} />}
            <div>{children}</div>
        </div>
    );
}

export function StatusDot({ state }: { state: GatewayState; }) {
    return <span className={`dot dot--${state}`} />;
}

/* ─── Form controls ──────────────────────────────────────── */

export function Field({
    label,
    hint,
    error,
    children,
}: {
    label: string;
    hint?: string;
    error?: string;
    children: ReactNode;
}) {
    return (
        <label className="field">
            <span className="field__label">{label}</span>
            {children}
            {error
                ? <span className="field__error">{error}</span>
                : hint && <span className="field__hint">{hint}</span>}
        </label>
    );
}

export function Toggle({
    label,
    hint,
    checked,
    onChange,
}: {
    label: string;
    hint?: string;
    checked: boolean;
    onChange: (next: boolean) => void;
}) {
    return (
        <button
            type="button"
            className="toggle"
            role="switch"
            aria-checked={checked}
            onClick={() => onChange(!checked)}
        >
            <span className="toggle__text">
                <span className="toggle__label">{label}</span>
                {hint && <span className="toggle__hint">{hint}</span>}
            </span>
            <span className={`switch${checked ? " switch--on" : ""}`} />
        </button>
    );
}

/**
 * Snowflake list editor. Only digits are accepted, because every Discord ID is
 * numeric and a pasted mention or link would otherwise become a dead filter.
 */
export function ChipInput({
    values,
    onChange,
    placeholder,
    tone = "allow",
}: {
    values: string[];
    onChange: (next: string[]) => void;
    placeholder?: string;
    tone?: "allow" | "block";
}) {
    const [draft, setDraft] = useState("");
    const inputRef = useRef<HTMLInputElement>(null);

    const commit = (raw: string) => {
        const found = raw.match(/\d{15,25}/g);
        if (!found) return;

        const next = [...values];
        for (const id of found) {
            if (!next.includes(id)) next.push(id);
        }
        onChange(next);
    };

    return (
        <div className="chips" onClick={() => inputRef.current?.focus()}>
            {values.map(id => (
                <span key={id} className={`chip${tone === "block" ? " chip--block" : ""}`}>
                    {id}
                    <button
                        type="button"
                        className="chip__x"
                        aria-label={`Remove ${id}`}
                        onClick={event => {
                            event.stopPropagation();
                            onChange(values.filter(entry => entry !== id));
                        }}
                    >
                        <IconX size={10} />
                    </button>
                </span>
            ))}
            <input
                ref={inputRef}
                className="chips__input"
                value={draft}
                placeholder={values.length === 0 ? placeholder : ""}
                inputMode="numeric"
                onChange={event => setDraft(event.target.value)}
                onPaste={event => {
                    const text = event.clipboardData.getData("text");
                    if (/\d{15,25}/.test(text)) {
                        event.preventDefault();
                        commit(text);
                        setDraft("");
                    }
                }}
                onKeyDown={event => {
                    if (event.key === "Enter" || event.key === "," || event.key === " ") {
                        event.preventDefault();
                        commit(draft);
                        setDraft("");
                        return;
                    }

                    if (event.key === "Backspace" && draft === "" && values.length > 0) {
                        onChange(values.slice(0, -1));
                    }
                }}
                onBlur={() => {
                    commit(draft);
                    setDraft("");
                }}
            />
        </div>
    );
}

/* ─── Toasts ─────────────────────────────────────────────── */

type ToastTone = "success" | "error" | "info";

interface Toast {
    id: number;
    tone: ToastTone;
    title: string;
    msg?: string;
}

const ToastContext = createContext<(tone: ToastTone, title: string, msg?: string) => void>(() => {});

export function useToast() {
    return useContext(ToastContext);
}

export function ToastHost({ children }: { children: ReactNode; }) {
    const [toasts, setToasts] = useState<Toast[]>([]);
    const nextId = useRef(1);

    const push = useCallback((tone: ToastTone, title: string, msg?: string) => {
        const id = nextId.current++;
        setToasts(current => [...current, { id, tone, title, msg }]);
        setTimeout(() => {
            setToasts(current => current.filter(toast => toast.id !== id));
        }, 4000);
    }, []);

    const value = useMemo(() => push, [push]);

    return (
        <ToastContext.Provider value={value}>
            {children}
            <div className="toasts">
                {toasts.map(toast => (
                    <div key={toast.id} className={`toast toast--${toast.tone}`}>
                        <span className="toast__icon">
                            {toast.tone === "success"
                                ? <IconCheck size={16} />
                                : toast.tone === "error"
                                    ? <IconAlert size={16} />
                                    : <IconInfo size={16} />}
                        </span>
                        <span className="toast__body">
                            <span className="toast__title">{toast.title}</span>
                            {toast.msg && <span className="toast__msg"> {toast.msg}</span>}
                        </span>
                    </div>
                ))}
            </div>
        </ToastContext.Provider>
    );
}
