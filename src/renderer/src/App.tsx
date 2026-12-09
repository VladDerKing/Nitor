import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
    api,
    type AppPrefs,
    type DetectorStatus,
    type LogEntry,
    type NitorConfig,
    type ClaimEvent,
    type EngineStats,
} from "./api";
import { useToast } from "./components";
import {
    IconClose,
    IconFilter,
    IconGauge,
    IconGitHub,
    IconMaximize,
    IconMinimize,
    IconPlay,
    IconRestore,
    IconSettings,
    IconStar,
    IconStop,
    IconTarget,
    IconTerminal,
    IconUsers,
    IconZap,
} from "./icons";
import { PROJECT } from "./meta";
import { Accounts } from "./views/Accounts";
import { Dashboard, formatUptime } from "./views/Dashboard";
import { Discover } from "./views/Discover";
import { Filters } from "./views/Filters";
import { Logs } from "./views/Logs";
import { Settings } from "./views/Settings";

type ViewId = "dashboard" | "accounts" | "discover" | "filters" | "settings" | "logs";

const NAV: { id: ViewId; label: string; icon: typeof IconGauge; }[] = [
    { id: "dashboard", label: "Dashboard", icon: IconGauge },
    { id: "accounts", label: "Accounts", icon: IconUsers },
    { id: "discover", label: "Discover", icon: IconTarget },
    { id: "filters", label: "Filters", icon: IconFilter },
    { id: "settings", label: "Settings", icon: IconSettings },
    { id: "logs", label: "Logs", icon: IconTerminal },
];

const TITLES: Record<ViewId, { title: string; sub: string; }> = {
    dashboard: { title: "Dashboard", sub: "Run state, counters and the live event feed." },
    accounts: { title: "Accounts", sub: "Detector accounts watch for links. Redeemer accounts claim them." },
    discover: { title: "Discover", sub: "Send detectors into popular servers and clear their verify gates." },
    filters: { title: "Filters", sub: "Narrow which servers, channels and posters are processed." },
    settings: { title: "Settings", sub: "Timing, connection fingerprint, webhook and app behaviour." },
    logs: { title: "Logs", sub: "Everything the engine reports, as it happens." },
};

const LOG_LIMIT = 3000;
const FEED_LIMIT = 60;

const EMPTY_STATS: EngineStats = {
    detected: 0, claimed: 0, failed: 0, skipped: 0, queued: 0, startedAt: null,
};

/** Short two-tone chime, synthesised so no audio file has to ship. */
function playClaimChime() {
    try {
        const Ctor = window.AudioContext ?? (window as any).webkitAudioContext;
        if (!Ctor) return;

        const ctx = new Ctor();
        const gain = ctx.createGain();
        gain.connect(ctx.destination);
        gain.gain.setValueAtTime(0.0001, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.16, ctx.currentTime + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.42);

        for (const [freq, at] of [[784, 0], [1175, 0.1]] as const) {
            const osc = ctx.createOscillator();
            osc.type = "sine";
            osc.frequency.value = freq;
            osc.connect(gain);
            osc.start(ctx.currentTime + at);
            osc.stop(ctx.currentTime + at + 0.3);
        }

        setTimeout(() => void ctx.close(), 700);
    } catch {
        // No audio device, or the context was blocked. A missed chime is harmless.
    }
}

export function App() {
    const toast = useToast();

    const [ready, setReady] = useState(false);
    const [view, setView] = useState<ViewId>("dashboard");
    const [maximized, setMaximized] = useState(false);
    const [version, setVersion] = useState("");
    const [encrypted, setEncrypted] = useState(true);

    const [saved, setSaved] = useState<{ config: NitorConfig; prefs: AppPrefs; } | null>(null);
    const [config, setConfig] = useState<NitorConfig | null>(null);
    const [prefs, setPrefs] = useState<AppPrefs | null>(null);

    const [running, setRunning] = useState(false);
    const [stats, setStats] = useState<EngineStats>(EMPTY_STATS);
    const [detectors, setDetectors] = useState<DetectorStatus[]>([]);
    const [feed, setFeed] = useState<ClaimEvent[]>([]);
    const [logs, setLogs] = useState<LogEntry[]>([]);
    const [startErrors, setStartErrors] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);

    // Read inside the event listener, which is registered once and must not be
    // torn down and rebuilt every time a preference changes.
    const soundRef = useRef(false);
    soundRef.current = prefs?.soundOnClaim ?? false;

    // Drives the sidebar uptime readout, which has no other reason to re-render.
    const [, setTick] = useState(0);
    useEffect(() => {
        if (!running) return;

        const timer = setInterval(() => setTick(value => value + 1), 1000);
        return () => clearInterval(timer);
    }, [running]);

    useEffect(() => {
        let alive = true;

        void (async () => {
            const [loaded, state, tail] = await Promise.all([
                api.getConfig(),
                api.getState(),
                api.getLogTail(),
            ]);

            if (!alive) return;

            setSaved({ config: loaded.config, prefs: loaded.prefs });
            setConfig(loaded.config);
            setPrefs(loaded.prefs);
            setEncrypted(loaded.encrypted);
            setVersion(loaded.version);

            setRunning(state.running);
            setStats(state.stats);
            setDetectors(state.detectors);
            setLogs(tail.slice(-LOG_LIMIT));
            setReady(true);
        })();

        return () => {
            alive = false;
        };
    }, []);

    useEffect(() => {
        const offLogs = api.on.logBatch(batch => {
            setLogs(current => {
                const next = current.concat(batch);
                return next.length > LOG_LIMIT ? next.slice(next.length - LOG_LIMIT) : next;
            });
        });

        const offStats = api.on.stats(setStats);
        const offDetectors = api.on.detectors(setDetectors);
        const offRunning = api.on.running(setRunning);
        const offMaximized = api.on.maximized(setMaximized);

        const offClaim = api.on.claim(event => {
            setFeed(current => [event, ...current].slice(0, FEED_LIMIT));

            if (event.result === "claimed" && soundRef.current) playClaimChime();
        });

        return () => {
            offLogs();
            offStats();
            offDetectors();
            offRunning();
            offMaximized();
            offClaim();
        };
    }, []);

    const dirty = useMemo(() => {
        if (!saved || !config || !prefs) return false;
        return JSON.stringify({ config, prefs }) !== JSON.stringify(saved);
    }, [saved, config, prefs]);

    const persist = useCallback(async (nextConfig: NitorConfig, nextPrefs: AppPrefs) => {
        const result = await api.saveConfig(nextConfig, nextPrefs);

        if (!result.ok) {
            toast("error", "Could not save", result.error);
            return false;
        }

        setSaved({ config: nextConfig, prefs: nextPrefs });
        return true;
    }, [toast]);

    const onSave = async () => {
        if (!config || !prefs) return;

        setBusy(true);
        const ok = await persist(config, prefs);
        setBusy(false);

        if (ok) toast("success", "Saved");
    };

    const onDiscard = () => {
        if (!saved) return;

        setConfig(saved.config);
        setPrefs(saved.prefs);
    };

    // Starting always persists first: the engine reads the saved config, so an
    // unsaved edit would otherwise run with values the window no longer shows.
    const onStart = async () => {
        if (!config || !prefs) return;

        setBusy(true);
        setStartErrors([]);

        if (dirty && !(await persist(config, prefs))) {
            setBusy(false);
            return;
        }

        const { errors } = await api.start();
        setBusy(false);

        if (errors.length > 0) {
            setStartErrors(errors);
            setView("dashboard");
            toast("error", "Cannot start", errors[0]);
            return;
        }

        toast("success", "Sniping started");
    };

    const onStop = async () => {
        setBusy(true);
        await api.stop();
        setBusy(false);
        toast("info", "Sniping stopped");
    };

    if (!ready || !config || !prefs) {
        return (
            <div className="shell">
                <TitleBar maximized={maximized} />
                <div className="shell__body" />
            </div>
        );
    }

    const head = TITLES[view];

    return (
        <div className="shell">
            <TitleBar maximized={maximized} />

            <div className="shell__body">
                <aside className="sidebar">
                    <div className="brand">
                        <span className="brand__mark"><IconZap size={16} /></span>
                        <span>
                            <span className="brand__name">Nitor</span>
                            {version && <span className="brand__version"> v{version}</span>}
                        </span>
                    </div>

                    <nav className="nav">
                        {NAV.map(item => {
                            const Glyph = item.icon;
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    className={`nav__item${view === item.id ? " nav__item--active" : ""}`}
                                    onClick={() => setView(item.id)}
                                >
                                    <Glyph size={16} />
                                    {item.label}
                                    {item.id === "dashboard" && stats.queued > 0 && (
                                        <span className="nav__badge">{stats.queued}</span>
                                    )}
                                </button>
                            );
                        })}
                    </nav>

                    <div className="runstate">
                        <span className={`dot dot--${running ? "ready" : "idle"}`} />
                        <span className="runstate__text">
                            <span className="runstate__label">{running ? "Running" : "Idle"}</span>
                            <span className="runstate__meta">
                                {running && stats.startedAt !== null
                                    ? formatUptime(Date.now() - stats.startedAt)
                                    : `${stats.claimed} claimed`}
                            </span>
                        </span>
                        <button
                            type="button"
                            className="runstate__toggle"
                            title={running ? "Stop sniping" : "Start sniping"}
                            aria-label={running ? "Stop sniping" : "Start sniping"}
                            disabled={busy}
                            onClick={running ? onStop : onStart}
                        >
                            {running ? <IconStop size={11} /> : <IconPlay size={11} />}
                        </button>
                    </div>

                    <button
                        type="button"
                        className="ghstar"
                        title={`Star ${PROJECT.name} on GitHub`}
                        onClick={() => void api.openExternal(PROJECT.repo)}
                    >
                        <IconGitHub size={15} />
                        <span className="ghstar__text">Star on GitHub</span>
                        <IconStar size={13} className="ghstar__star" />
                    </button>

                    <p className="credit">
                        <button
                            type="button"
                            className="credit__link"
                            title={`${PROJECT.founder} on GitHub`}
                            onClick={() => void api.openExternal(PROJECT.profile)}
                        >
                            {PROJECT.founder}
                        </button>
                        <span className="credit__role">Founder</span>
                    </p>
                </aside>

                <main className="content">
                    {view !== "dashboard" && (
                        <header className="page-head">
                            <h1 className="page-head__title">{head.title}</h1>
                            <p className="page-head__sub">{head.sub}</p>
                        </header>
                    )}

                    {view === "dashboard" && (
                        <Dashboard
                            running={running}
                            stats={stats}
                            detectors={detectors}
                            feed={feed}
                            startErrors={startErrors}
                            busy={busy}
                            onStart={onStart}
                            onStop={onStop}
                        />
                    )}

                    {view === "accounts" && (
                        <Accounts config={config} encrypted={encrypted} onChange={setConfig} />
                    )}

                    {view === "discover" && <Discover config={config} onChange={setConfig} />}

                    {view === "filters" && <Filters config={config} onChange={setConfig} />}

                    {view === "settings" && (
                        <Settings
                            config={config}
                            prefs={prefs}
                            onChange={setConfig}
                            onPrefs={setPrefs}
                        />
                    )}

                    {view === "logs" && <Logs entries={logs} onClear={() => setLogs([])} />}

                    {dirty && (
                        <div className="savebar">
                            <span className="savebar__note">
                                {running ? "Saved changes apply on the next run." : "Unsaved changes"}
                            </span>
                            <button type="button" className="btn btn--ghost" onClick={onDiscard} disabled={busy}>
                                Discard
                            </button>
                            <button type="button" className="btn btn--run btn--sm" onClick={onSave} disabled={busy}
                                style={{ height: 34, padding: "0 var(--space-5)", fontSize: "var(--text-base)" }}>
                                Save changes
                            </button>
                        </div>
                    )}
                </main>
            </div>
        </div>
    );
}

function TitleBar({ maximized }: { maximized: boolean; }) {
    return (
        <div className="titlebar">
            <span className="titlebar__title">NITOR</span>
            <div className="titlebar__controls">
                <button
                    type="button"
                    className="titlebar__btn"
                    aria-label="Minimize"
                    onClick={() => api.window.minimize()}
                >
                    <IconMinimize size={14} />
                </button>
                <button
                    type="button"
                    className="titlebar__btn"
                    aria-label={maximized ? "Restore" : "Maximize"}
                    onClick={() => api.window.maximize()}
                >
                    {maximized ? <IconRestore size={13} /> : <IconMaximize size={13} />}
                </button>
                <button
                    type="button"
                    className="titlebar__btn titlebar__btn--close"
                    aria-label="Close"
                    onClick={() => api.window.close()}
                >
                    <IconClose size={14} />
                </button>
            </div>
        </div>
    );
}
