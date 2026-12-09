import { useEffect, useState } from "react";

import type { DetectorStatus, ClaimEvent, EngineStats } from "../api";
import { Empty, Section, StatusDot } from "../components";
import { IconAlert, IconGift, IconPlay, IconStop, IconTarget } from "../icons";

const STATE_TEXT: Record<DetectorStatus["state"], string> = {
    idle: "Idle",
    connecting: "Connecting",
    open: "Handshake",
    ready: "Live",
    reconnecting: "Retrying",
    closed: "Stopped",
};

export function formatUptime(ms: number) {
    const total = Math.floor(ms / 1000);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;

    const pad = (value: number) => String(value).padStart(2, "0");
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

/** Ticks once a second only while a run is live, so an idle window stays quiet. */
function useElapsed(startedAt: number | null) {
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        if (startedAt === null) return;

        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [startedAt]);

    return startedAt === null ? 0 : Math.max(0, now - startedAt);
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
            {/* Keyed on the value so the pop animation replays on every change. */}
            <span
                key={value}
                className={`stat__value stat__value--pop${live ? "" : " stat__value--zero"}`}
            >
                {value}
            </span>
        </div>
    );
}

export function Dashboard({
    running,
    stats,
    detectors,
    feed,
    startErrors,
    busy,
    onStart,
    onStop,
}: {
    running: boolean;
    stats: EngineStats;
    detectors: DetectorStatus[];
    feed: ClaimEvent[];
    startErrors: string[];
    busy: boolean;
    onStart: () => void;
    onStop: () => void;
}) {
    const elapsed = useElapsed(stats.startedAt);
    const liveCount = detectors.filter(detector => detector.state === "ready").length;

    return (
        <div className="view">
            <div className={`hero${running ? " hero--live" : ""}`}>
                <div className="hero__text">
                    <p className="hero__title">{running ? "Running" : "Ready to run"}</p>
                    <p className="hero__meta">
                        {running
                            ? `${formatUptime(elapsed)} · ${liveCount}/${detectors.length} detectors live · ${stats.queued} queued`
                            : `${detectors.length} detector${detectors.length === 1 ? "" : "s"} configured`}
                    </p>

                    {startErrors.length > 0 && (
                        <div className="hero__errors">
                            {startErrors.map(error => (
                                <span key={error} className="hero__error">
                                    <IconAlert size={13} />
                                    {error}
                                </span>
                            ))}
                        </div>
                    )}
                </div>

                <button
                    type="button"
                    className={`btn btn--run${running ? " btn--stop" : ""}`}
                    onClick={running ? onStop : onStart}
                    disabled={busy}
                >
                    {running ? <IconStop size={15} /> : <IconPlay size={15} />}
                    {running ? "Stop" : "Start sniping"}
                </button>
            </div>

            <div className="stats">
                <StatCard label="Detected" value={stats.detected} />
                <StatCard label="Claimed" value={stats.claimed} variant="claimed" />
                <StatCard label="Failed" value={stats.failed} variant="failed" />
                <StatCard label="Skipped" value={stats.skipped} />
            </div>

            <div className="grid-2">
                <div>
                    <Section title="Detectors">
                        <div className="card">
                            {detectors.length === 0 ? (
                                <Empty
                                    icon={<IconTarget size={18} />}
                                    title="No detectors yet"
                                    hint="Add an account under Accounts to start watching channels."
                                />
                            ) : (
                                detectors.map(detector => (
                                    <div key={detector.id} className="detector">
                                        <StatusDot state={detector.state} />
                                        <div className="detector__text">
                                            <p className="detector__label">{detector.label}</p>
                                            <p className="detector__meta">
                                                {detector.detail
                                                    ?? (detector.username
                                                        ? `${detector.username}${detector.guildCount !== undefined ? ` · ${detector.guildCount} guilds` : ""}`
                                                        : "Not connected")}
                                            </p>
                                        </div>
                                        <span className="detector__state">{STATE_TEXT[detector.state]}</span>
                                    </div>
                                ))
                            )}
                        </div>
                    </Section>
                </div>

                <div>
                    <Section title="Activity">
                        <div className="card">
                            {feed.length === 0 ? (
                                <Empty
                                    icon={<IconGift size={18} />}
                                    title="No events yet"
                                    hint={running
                                        ? "Watching for gift links."
                                        : "Start a run and detected gifts land here."}
                                />
                            ) : (
                                <div className="feed">
                                    {feed.map(event => (
                                        <div key={event.id} className="feed__row">
                                            <span className={`tagpill tagpill--${event.result}`}>
                                                {event.result}
                                            </span>
                                            <span className="feed__code">{event.code}</span>
                                            <span className="feed__detail">
                                                {[
                                                    event.giftName,
                                                    event.result === "claimed" ? event.redeemerLabel : event.error,
                                                    `${event.elapsedMs}ms`,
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
        </div>
    );
}
