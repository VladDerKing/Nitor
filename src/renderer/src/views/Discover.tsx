import { useCallback, useEffect, useState } from "react";

import {
    api,
    type JoinEvent,
    type JoinHistoryRow,
    type JoinProgress,
    type NitorConfig,
} from "../api";
import { Banner, Empty, Field, Section, Toggle, useToast } from "../components";
import { IconAlert, IconEye, IconPlay, IconRefresh, IconStop, IconTarget, IconTrash } from "../icons";

const FEED_LIMIT = 200;

/** Reuses the event feed's pill colours: a would-join reads as a skip. */
const OUTCOME_TONE: Record<JoinEvent["outcome"], string> = {
    "joined": "claimed",
    "would-join": "skipped",
    "skipped": "skipped",
    "failed": "failed",
};

const OUTCOME_TEXT: Record<JoinEvent["outcome"], string> = {
    "joined": "joined",
    "would-join": "would join",
    "skipped": "skipped",
    "failed": "failed",
};

function compactCount(value: number) {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M members`;
    if (value >= 1_000) return `${Math.round(value / 1_000)}k members`;
    return `${value} members`;
}

function gateText(event: JoinEvent) {
    if (event.outcome !== "joined") return event.error ?? null;
    if (event.gates.length > 0) return event.gates.join(" · ");
    return event.error ?? "no gate found";
}

/**
 * Kept as free text while focused so a half-typed word or a trailing comma is
 * not normalised away under the cursor. The list is rebuilt on blur.
 */
function KeywordInput({
    values,
    onChange,
}: {
    values: string[];
    onChange: (next: string[]) => void;
}) {
    const [draft, setDraft] = useState<string | null>(null);

    const commit = (raw: string) => {
        const next: string[] = [];
        for (const word of raw.split(",")) {
            const clean = word.trim().toLowerCase();
            if (clean && !next.includes(clean)) next.push(clean);
        }

        setDraft(null);
        onChange(next);
    };

    return (
        <input
            className="input"
            placeholder="verify, rules, agree"
            value={draft ?? values.join(", ")}
            onChange={event => setDraft(event.target.value)}
            onBlur={event => commit(event.target.value)}
            onKeyDown={event => {
                if (event.key === "Enter") event.currentTarget.blur();
            }}
        />
    );
}

function StatCard({
    label,
    value,
    variant,
}: {
    label: string;
    value: number;
    variant?: "claimed" | "failed";
}) {
    const live = value > 0;

    return (
        <div className={`stat${variant ? ` stat--${variant}` : ""}${live ? " stat--live" : ""}`}>
            <span className="stat__label">{label}</span>
            <span
                key={value}
                className={`stat__value stat__value--pop${live ? "" : " stat__value--zero"}`}
            >
                {value}
            </span>
        </div>
    );
}

export function Discover({
    config,
    onChange,
}: {
    config: NitorConfig;
    onChange: (next: NitorConfig) => void;
}) {
    const toast = useToast();

    const [progress, setProgress] = useState<JoinProgress | null>(null);
    const [feed, setFeed] = useState<JoinEvent[]>([]);
    const [history, setHistory] = useState<JoinHistoryRow[] | null>(null);
    const [errors, setErrors] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);

    const setJoin = (patch: Partial<NitorConfig["join"]>) => {
        onChange({ ...config, join: { ...config.join, ...patch } });
    };

    const loadHistory = useCallback(async () => {
        setHistory(null);
        setHistory(await api.discoverHistory());
    }, []);

    useEffect(() => {
        void (async () => setProgress(await api.discoverState()))();
        void loadHistory();
    }, [loadHistory]);

    useEffect(() => {
        const offProgress = api.on.joinProgress(setProgress);
        const offJoin = api.on.join(event => {
            setFeed(current => [event, ...current].slice(0, FEED_LIMIT));
        });

        return () => {
            offProgress();
            offJoin();
        };
    }, []);

    const running = progress?.running ?? false;
    const dryRun = progress?.dryRun ?? false;

    const onRun = async (asDryRun: boolean) => {
        setBusy(true);
        setErrors([]);
        setFeed([]);

        const result = await api.discover(asDryRun);
        setBusy(false);

        if (result.errors.length > 0) {
            setErrors(result.errors);
            toast("error", "Cannot start", result.errors[0]);
            return;
        }

        toast("info", asDryRun ? "Dry run started" : "Joining servers");
    };

    const onStop = async () => {
        setBusy(true);
        await api.discoverStop();
        setBusy(false);
    };

    const onReset = async (row: JoinHistoryRow) => {
        const result = await api.discoverReset(row.id);

        if (!result.ok) {
            toast("error", "Could not reset", result.error);
            return;
        }

        toast("success", `Cleared history for ${row.label}`);
        void loadHistory();
    };

    const headline = running
        ? (dryRun ? "Checking what it would join" : "Joining servers")
        : "Discover servers";

    const meta = running && progress
        ? `${progress.accountLabel ?? "..."} · account ${Math.min(progress.accountsDone + 1, progress.accountsTotal)}/${progress.accountsTotal}`
        : `${config.detectors.length} detector${config.detectors.length === 1 ? "" : "s"} · up to ${config.join.maxPerAccount} server${config.join.maxPerAccount === 1 ? "" : "s"} each`;

    return (
        <div className="view">
            <div className={`hero${running ? " hero--live" : ""}`}>
                <div className="hero__text">
                    <p className="hero__title">{headline}</p>
                    <p className="hero__meta">{meta}</p>

                    {errors.length > 0 && (
                        <div className="hero__errors">
                            {errors.map(error => (
                                <span key={error} className="hero__error">
                                    <IconAlert size={13} />
                                    {error}
                                </span>
                            ))}
                        </div>
                    )}
                </div>

                {running ? (
                    <button type="button" className="btn btn--run" disabled={busy} onClick={() => void onStop()}>
                        <IconStop size={15} />
                        Stop
                    </button>
                ) : (
                    <>
                        <button
                            type="button"
                            className="btn btn--ghost"
                            disabled={busy}
                            onClick={() => void onRun(true)}
                        >
                            <IconEye size={15} />
                            Dry run
                        </button>
                        <button
                            type="button"
                            className="btn btn--run"
                            disabled={busy}
                            onClick={() => void onRun(false)}
                        >
                            <IconPlay size={15} />
                            Join for real
                        </button>
                    </>
                )}
            </div>

            <Banner>
                Only detector accounts join, because they are the ones that need to see gift links.
                Redeemers are left alone. Every account keeps its own history, so none of them joins a
                server it has already been sent to.
            </Banner>

            <Banner tone="warn">
                Joining a lot of servers quickly is what Discord's spam checks watch for. Dry run first,
                keep the delay high, and try a small batch before a long one.
            </Banner>

            <div className="stats">
                <StatCard label={dryRun ? "Would join" : "Joined"}
                    value={dryRun ? (progress?.skipped ?? 0) : (progress?.joined ?? 0)}
                    variant="claimed" />
                <StatCard label="Failed" value={progress?.failed ?? 0} variant="failed" />
                <StatCard label="Accounts done" value={progress?.accountsDone ?? 0} />
                <StatCard label="Detectors" value={config.detectors.length} />
            </div>

            <div className="grid-2">
                <div>
                    <Section
                        title="Per account history"
                        action={
                            <button type="button" className="btn btn--ghost btn--sm" onClick={() => void loadHistory()}>
                                <IconRefresh size={13} />
                                Refresh
                            </button>
                        }
                    >
                        <div className="card">
                            {history === null ? (
                                <Empty
                                    icon={<IconRefresh size={18} />}
                                    title="Checking accounts"
                                    hint="Reading each detector's identity from Discord."
                                />
                            ) : history.length === 0 ? (
                                <Empty
                                    icon={<IconTarget size={18} />}
                                    title="No detectors yet"
                                    hint="Add an account under Accounts first."
                                />
                            ) : (
                                history.map(row => (
                                    <div key={row.id} className="detector">
                                        <div className="detector__text">
                                            <p className="detector__label">{row.label}</p>
                                            <p className="detector__meta">
                                                {row.error ?? `${row.username ?? "?"} · ${row.count} server${row.count === 1 ? "" : "s"} joined`}
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            className="btn btn--ghost btn--sm"
                                            disabled={row.count === 0 || running}
                                            onClick={() => void onReset(row)}
                                        >
                                            <IconTrash size={13} />
                                            Forget
                                        </button>
                                    </div>
                                ))
                            )}
                        </div>
                    </Section>
                </div>

                <div>
                    <Section title="Results">
                        <div className="card">
                            {feed.length === 0 ? (
                                <Empty
                                    icon={<IconTarget size={18} />}
                                    title="Nothing yet"
                                    hint="A dry run lists what each detector would join and changes nothing."
                                />
                            ) : (
                                <div className="feed">
                                    {feed.map(event => (
                                        <div key={event.id} className="feed__row">
                                            <span className={`tagpill tagpill--${OUTCOME_TONE[event.outcome]}`}>
                                                {OUTCOME_TEXT[event.outcome]}
                                            </span>
                                            <span className="feed__code">{event.guildName}</span>
                                            <span className="feed__detail">
                                                {[
                                                    compactCount(event.memberCount),
                                                    event.accountLabel,
                                                    gateText(event),
                                                ].filter(Boolean).join(" · ")}
                                            </span>
                                            <span className="feed__time">
                                                {new Date(event.at).toLocaleTimeString("en-GB", { hour12: false })}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </Section>
                </div>
            </div>

            <Section title="Limits">
                <div className="form-grid">
                    <Field label="Servers per account" hint="How many to join in one run.">
                        <input
                            className="input"
                            type="number"
                            min={1}
                            max={200}
                            value={config.join.maxPerAccount}
                            onChange={event => setJoin({ maxPerAccount: Number(event.target.value) })}
                        />
                    </Field>

                    <Field label="Delay between joins" hint="Milliseconds. Higher is safer.">
                        <input
                            className="input"
                            type="number"
                            min={1000}
                            step={500}
                            value={config.join.joinDelayMs}
                            onChange={event => setJoin({ joinDelayMs: Number(event.target.value) })}
                        />
                    </Field>

                    <Field label="Minimum members" hint="Skip servers smaller than this. 0 joins any size.">
                        <input
                            className="input"
                            type="number"
                            min={0}
                            step={100}
                            value={config.join.minMemberCount}
                            onChange={event => setJoin({ minMemberCount: Number(event.target.value) })}
                        />
                    </Field>

                    <Field label="Verify delay" hint="Milliseconds to wait after joining before looking.">
                        <input
                            className="input"
                            type="number"
                            min={0}
                            step={500}
                            value={config.join.verifyDelayMs}
                            onChange={event => setJoin({ verifyDelayMs: Number(event.target.value) })}
                        />
                    </Field>
                </div>
            </Section>

            <Section title="Getting past gates">
                <Toggle
                    label="Clear gates after joining"
                    hint="Accepts the rules modal, answers the onboarding questions, then looks for a verify button. A server can use any mix of the three."
                    checked={config.join.autoVerify}
                    onChange={next => setJoin({ autoVerify: next })}
                />

                <Toggle
                    label="Pick every onboarding option"
                    hint="Onboarding options carry the channels they unlock, so choosing all of them on a multi-select leaves the most channels visible. Turn off to pick one answer per question."
                    checked={config.join.onboardingPickAll}
                    onChange={next => setJoin({ onboardingPickAll: next })}
                />

                <Field
                    label="Verify button keywords"
                    hint="Comma separated. Only used for the button gate, matched against channel names and button labels."
                >
                    <KeywordInput
                        values={config.join.verifyKeywords}
                        onChange={values => setJoin({ verifyKeywords: values })}
                    />
                </Field>
            </Section>
        </div>
    );
}
