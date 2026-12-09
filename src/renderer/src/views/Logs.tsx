import { useEffect, useMemo, useRef, useState } from "react";

import type { LogEntry, LogLevel } from "../api";
import { Empty } from "../components";
import { IconCopy, IconTerminal, IconTrash } from "../icons";

type Scope = "all" | "claim" | "warn" | "error";

const SCOPES: { value: Scope; label: string; }[] = [
    { value: "all", label: "All" },
    { value: "claim", label: "Events" },
    { value: "warn", label: "Warnings" },
    { value: "error", label: "Errors" },
];

const SCOPE_LEVELS: Record<Scope, LogLevel[] | null> = {
    all: null,
    claim: ["claim", "success"],
    warn: ["warn"],
    error: ["error"],
};

function stamp(at: number) {
    return new Date(at).toLocaleTimeString("en-GB", { hour12: false });
}

export function Logs({
    entries,
    onClear,
}: {
    entries: LogEntry[];
    onClear: () => void;
}) {
    const [scope, setScope] = useState<Scope>("all");
    const [query, setQuery] = useState("");
    const [pinned, setPinned] = useState(true);
    const boxRef = useRef<HTMLDivElement>(null);

    const visible = useMemo(() => {
        const levels = SCOPE_LEVELS[scope];
        const needle = query.trim().toLowerCase();

        return entries.filter(entry => {
            if (levels && !levels.includes(entry.level)) return false;
            if (!needle) return true;
            return entry.msg.toLowerCase().includes(needle)
                || entry.tag.toLowerCase().includes(needle);
        });
    }, [entries, scope, query]);

    // Sticks to the bottom only while the reader is already there, so scrolling
    // back to read something is not yanked away by the next line.
    useEffect(() => {
        if (!pinned) return;

        const box = boxRef.current;
        if (box) box.scrollTop = box.scrollHeight;
    }, [visible.length, pinned]);

    return (
        <div className="view">
            <div className="logbar">
                <div className="seg">
                    {SCOPES.map(option => (
                        <button
                            key={option.value}
                            type="button"
                            className={`seg__btn${scope === option.value ? " seg__btn--active" : ""}`}
                            onClick={() => setScope(option.value)}
                        >
                            {option.label}
                        </button>
                    ))}
                </div>

                <div className="logbar__search">
                    <input
                        className="input"
                        value={query}
                        placeholder="Filter lines"
                        onChange={event => setQuery(event.target.value)}
                    />
                </div>

                <button
                    type="button"
                    className={`btn btn--sm${pinned ? "" : " btn--ghost"}`}
                    title="Follow new lines"
                    onClick={() => setPinned(current => !current)}
                >
                    {pinned ? "Following" : "Paused"}
                </button>

                <button
                    type="button"
                    className="btn btn--sm btn--ghost"
                    title="Copy visible lines"
                    onClick={() => {
                        const text = visible
                            .map(entry => `${stamp(entry.at)} [${entry.tag}] ${entry.msg}`)
                            .join("\n");
                        void navigator.clipboard.writeText(text);
                    }}
                >
                    <IconCopy size={13} />
                    Copy
                </button>

                <button
                    type="button"
                    className="btn btn--sm btn--ghost"
                    title="Clear the view"
                    onClick={onClear}
                >
                    <IconTrash size={13} />
                    Clear
                </button>
            </div>

            <div
                className="logs"
                ref={boxRef}
                onScroll={event => {
                    const box = event.currentTarget;
                    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
                    setPinned(atBottom);
                }}
            >
                {visible.length === 0 ? (
                    <Empty
                        icon={<IconTerminal size={18} />}
                        title={entries.length === 0 ? "No log output yet" : "Nothing matches"}
                        hint={entries.length === 0
                            ? "Engine output appears here once a run starts."
                            : "Try a different filter or search."}
                    />
                ) : (
                    visible.map(entry => (
                        <div key={entry.id} className={`logline logline--${entry.level}`}>
                            <span className="logline__time">{stamp(entry.at)}</span>
                            <span className="logline__tag">{entry.tag}</span>
                            <span>{entry.msg}</span>
                        </div>
                    ))
                )}
            </div>
        </div>
    );
}
