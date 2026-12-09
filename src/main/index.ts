import { join } from "path";
import { existsSync, writeFileSync } from "fs";
import {
    app,
    BrowserWindow,
    dialog,
    ipcMain,
    Menu,
    nativeImage,
    Notification,
    shell,
    Tray,
} from "electron";

import {
    normalizeConfig,
    validateForStart,
    type NitorConfig,
} from "../engine/config.js";
import { fetchSelf, refreshFingerprint } from "../engine/discord.js";
import { AccountSession, createSessions } from "../engine/session.js";
import { GuildJoiner, type JoinEvent, type JoinProgress } from "../engine/joiner.js";
import { setCaptchaExtension, solveCaptchaInBrowser } from "./captchaBrowser.js";
import { getTail, logBus, setConsoleOutput, setLogFile, type LogEntry } from "../engine/logger.js";
import { GiftEngine, type DetectorStatus, type ClaimEvent, type EngineStats } from "../engine/engine.js";
import { sendCodeForwardWebhook } from "../engine/webhook.js";
import { addJoined, clearJoined, countJoined, getJoined } from "./joinedStore.js";
import {
    defaultPrefs,
    importLegacyConfig,
    readStore,
    writeStore,
    type AppPrefs,
} from "./store.js";

const isDev = !app.isPackaged;

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let engine: GiftEngine | null = null;
let joiner: GuildJoiner | null = null;
let quitting = false;

let config: NitorConfig = normalizeConfig(null);
let prefs: AppPrefs = defaultPrefs();
let encryptionAvailable = false;

// A busy channel can emit hundreds of lines a second. Batching keeps the
// renderer from spending its frame budget in the IPC handler.
const LOG_FLUSH_MS = 120;
let logBuffer: LogEntry[] = [];
let logFlushTimer: ReturnType<typeof setTimeout> | null = null;

function send(channel: string, payload?: unknown) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, payload);
    }
}

function flushLogs() {
    logFlushTimer = null;
    if (logBuffer.length === 0) return;

    const batch = logBuffer;
    logBuffer = [];
    send("log:batch", batch);
}

function queueLog(entry: LogEntry) {
    logBuffer.push(entry);
    if (logFlushTimer === null) {
        logFlushTimer = setTimeout(flushLogs, LOG_FLUSH_MS);
    }
}

function iconPath() {
    const candidates = [
        join(__dirname, "../../resources/icon.png"),
        join(process.resourcesPath, "icon.png"),
    ];
    return candidates.find(existsSync) ?? "";
}

function appIcon() {
    const path = iconPath();
    return path ? nativeImage.createFromPath(path) : undefined;
}

function runningState() {
    return {
        running: engine?.isRunning() ?? false,
        stats: engine?.getStats() ?? {
            detected: 0, claimed: 0, failed: 0, skipped: 0, queued: 0, startedAt: null,
        },
        detectors: engine?.getDetectors() ?? config.detectors.map(detector => ({
            id: detector.id,
            label: detector.label,
            state: "idle" as const,
        })),
    };
}

function idleJoinProgress() {
    return {
        running: false,
        dryRun: false,
        accountLabel: null,
        accountsDone: 0,
        accountsTotal: config.detectors.length,
        joined: 0,
        skipped: 0,
        failed: 0,
        startedAt: null,
    };
}

function updateTray() {
    if (!tray) return;

    const state = runningState();
    tray.setToolTip(
        state.running
            ? `Nitor — sniping · ${state.stats.claimed} claimed`
            : "Nitor — idle",
    );

    tray.setContextMenu(Menu.buildFromTemplate([
        { label: state.running ? "Running" : "Idle", enabled: false },
        { type: "separator" },
        { label: "Show Nitor", click: () => revealWindow() },
        {
            label: state.running ? "Stop sniping" : "Start sniping",
            click: () => {
                if (state.running) stopEngine();
                else startEngine();
            },
        },
        { type: "separator" },
        {
            label: "Quit",
            click: () => {
                quitting = true;
                app.quit();
            },
        },
    ]));
}

function revealWindow() {
    if (!mainWindow) return;

    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
}

function wireEngine(instance: GiftEngine) {
    instance.on("stats", (stats: EngineStats) => {
        send("engine:stats", stats);
        updateTray();
    });

    instance.on("detectors", (detectors: DetectorStatus[]) => {
        send("engine:detectors", detectors);
    });

    instance.on("claim", (event: ClaimEvent) => {
        send("engine:claim", event);

        if (event.result === "claimed" && prefs.notifyOnClaim && Notification.isSupported()) {
            new Notification({
                title: "Gift claimed",
                body: event.giftName
                    ? `${event.giftName} · ${event.code} (${event.elapsedMs}ms)`
                    : `${event.code} via ${event.redeemerLabel} (${event.elapsedMs}ms)`,
                icon: appIcon(),
                silent: true,
            }).show();
        }
    });
}

function startEngine(): string[] {
    if (engine?.isRunning()) return [];

    const errors = validateForStart(config);
    if (errors.length > 0) return errors;

    engine = new GiftEngine(config, solveCaptchaInBrowser);
    wireEngine(engine);
    engine.start();

    send("engine:running", true);
    updateTray();
    return [];
}

function stopEngine() {
    if (!engine) return;

    engine.stop();
    engine.removeAllListeners();
    engine = null;

    send("engine:running", false);
    send("engine:stats", runningState().stats);
    send("engine:detectors", runningState().detectors);
    updateTray();
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1180,
        height: 780,
        minWidth: 980,
        minHeight: 640,
        show: false,
        frame: false,
        backgroundColor: "#0a0a0f",
        icon: appIcon(),
        webPreferences: {
            preload: join(__dirname, "../preload/index.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
        },
    });

    mainWindow.on("ready-to-show", () => {
        mainWindow?.show();
    });

    mainWindow.on("maximize", () => send("win:maximized", true));
    mainWindow.on("unmaximize", () => send("win:maximized", false));

    // With a tray running, the close button parks the app instead of killing a
    // live engine session. Quit still goes through the tray menu or the X twice.
    mainWindow.on("close", event => {
        if (quitting || !prefs.minimizeToTray) return;

        event.preventDefault();
        mainWindow?.hide();
    });

    mainWindow.on("closed", () => {
        mainWindow = null;
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        void shell.openExternal(url);
        return { action: "deny" };
    });

    if (isDev && process.env.ELECTRON_RENDERER_URL) {
        void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
    } else {
        void mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
    }
}

function createTray() {
    const icon = appIcon();
    if (!icon) return;

    tray = new Tray(icon.resize({ width: 16, height: 16 }));
    tray.on("click", () => revealWindow());
    updateTray();
}

/**
 * One throwaway session for a single check, on that account's own proxy and
 * with its own cookie jar, so a token check presents the same fingerprint the
 * real run will.
 */
async function withSession<T>(
    account: { id?: string; label?: string; token: string; proxy?: string; },
    run: (session: AccountSession) => Promise<T>,
    onBadProxy: (error: string) => T,
): Promise<T> {
    const made = AccountSession.create({
        id: account.id ?? "check",
        label: account.label ?? "check",
        token: account.token,
        buildNumber: config.clientBuildNumber,
        proxy: account.proxy,
    });

    if (!made.ok) return onBadProxy(made.error);

    try {
        await made.session.primeCookies();
        return await run(made.session);
    } finally {
        await made.session.destroy();
    }
}

function registerIpc() {
    ipcMain.handle("config:get", () => ({
        config,
        prefs,
        encrypted: encryptionAvailable,
        version: app.getVersion(),
    }));

    ipcMain.handle("config:save", (_event, payload: { config: unknown; prefs: Partial<AppPrefs>; }) => {
        config = normalizeConfig(payload.config);
        prefs = { ...prefs, ...payload.prefs };
        setCaptchaExtension(config.captcha.extensionPath);

        try {
            writeStore(config, prefs);
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }

        return { ok: true, config, prefs };
    });

    ipcMain.handle("config:exportDetectors", async (_event, detectors: unknown) => {
        const list = Array.isArray(detectors) ? detectors : [];
        if (list.length === 0) return { ok: false as const, error: "No detectors to export" };

        const result = await dialog.showSaveDialog({
            title: "Export detectors",
            defaultPath: "detectors.json",
            filters: [
                { name: "JSON", extensions: ["json"] },
                { name: "Text (token:proxy)", extensions: ["txt"] },
            ],
        });

        if (result.canceled || !result.filePath) return { ok: false as const, canceled: true };

        try {
            const shaped = list.map((entry: any) => ({
                label: String(entry?.label ?? ""),
                token: String(entry?.token ?? ""),
                proxy: String(entry?.proxy ?? ""),
            }));

            if (result.filePath.toLowerCase().endsWith(".txt")) {
                const lines = shaped
                    .filter(d => d.token)
                    .map(d => d.proxy ? `${d.token}:${d.proxy}` : d.token)
                    .join("\n");
                writeFileSync(result.filePath, lines + "\n", "utf8");
            } else {
                writeFileSync(result.filePath, JSON.stringify(shaped, null, 2), "utf8");
            }

            return { ok: true as const, path: result.filePath, count: shaped.length };
        } catch (err) {
            return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
        }
    });

    ipcMain.handle("config:importLegacy", async () => {
        const result = await dialog.showOpenDialog({
            title: "Import config.json",
            filters: [{ name: "JSON", extensions: ["json"] }],
            properties: ["openFile"],
        });

        if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true };

        try {
            const imported = importLegacyConfig(result.filePaths[0]);
            return { ok: true, config: imported };
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    });

    ipcMain.handle("engine:start", () => ({ errors: startEngine() }));

    ipcMain.handle("engine:stop", () => {
        stopEngine();
        return { ok: true };
    });

    ipcMain.handle("engine:state", () => runningState());

    ipcMain.handle("joiner:start", (_event, dryRun: boolean) => {
        if (joiner?.isRunning()) return { errors: ["A discovery run is already going."] };
        if (config.detectors.length === 0) return { errors: ["Add at least one detector account."] };

        const missing = config.detectors.filter(detector => !detector.token);
        if (missing.length > 0) {
            return { errors: [`Detector "${missing[0].label}" has no token.`] };
        }

        const built = createSessions(config.detectors, config.clientBuildNumber);
        if (built.errors.length > 0) return { errors: built.errors };

        const sessions = built.sessions;

        joiner = new GuildJoiner(
            sessions,
            config.join,
            config.captcha,
            config.presence,
            { getJoined, addJoined },
            solveCaptchaInBrowser,
        );

        joiner.on("progress", (progress: JoinProgress) => send("joiner:progress", progress));
        joiner.on("join", (event: JoinEvent) => send("joiner:join", event));
        joiner.on("done", (progress: JoinProgress) => {
            send("joiner:progress", progress);

            // The run owns these sessions, so their proxy pools close with it.
            for (const session of sessions) void session.destroy();

            if (!progress.dryRun && prefs.notifyOnClaim && Notification.isSupported()) {
                new Notification({
                    title: "Nitor discovery finished",
                    body: `${progress.joined} joined, ${progress.failed} failed.`,
                    icon: appIcon(),
                    silent: true,
                }).show();
            }
        });

        void joiner.run(Boolean(dryRun));
        return { errors: [] };
    });

    ipcMain.handle("joiner:stop", () => {
        joiner?.stop();
        return { ok: true };
    });

    ipcMain.handle("joiner:state", () => joiner?.getProgress() ?? idleJoinProgress());

    ipcMain.handle("joiner:history", async () => {
        const rows = await Promise.all(config.detectors.map(async detector => {
            if (!detector.token) {
                return { id: detector.id, label: detector.label, userId: null, count: 0, error: "No token" };
            }

            return withSession(
                detector,
                async session => {
                    const self = await fetchSelf(session);
                    if (!self.ok) {
                        return { id: detector.id, label: detector.label, userId: null, count: 0, error: self.error };
                    }

                    return {
                        id: detector.id,
                        label: detector.label,
                        userId: self.user.id,
                        username: self.user.username,
                        count: countJoined(self.user.id),
                    };
                },
                error => ({ id: detector.id, label: detector.label, userId: null, count: 0, error }),
            );
        }));

        return rows;
    });

    ipcMain.handle("joiner:reset", async (_event, rowId: string) => {
        const detector = config.detectors.find(entry => entry.id === rowId);
        if (!detector?.token) return { ok: false, error: "Unknown account" };

        return withSession(
            detector,
            async session => {
                const self = await fetchSelf(session);
                if (!self.ok) return { ok: false as const, error: self.error };

                clearJoined(self.user.id);
                return { ok: true as const };
            },
            error => ({ ok: false as const, error }),
        );
    });

    ipcMain.handle("token:validate", async (_event, token: string, proxy?: string) => {
        const trimmed = String(token ?? "").trim();
        if (!trimmed) return { ok: false, error: "No token" };

        return withSession(
            { token: trimmed, proxy },
            session => fetchSelf(session),
            error => ({ ok: false as const, error }),
        );
    });

    // Posts a fake gift link so the user can confirm the relay channel and the
    // receiving client before a real code depends on it. The code is not real,
    // so any client that picks it up simply fails to claim.
    ipcMain.handle("webhook:testForward", async (_event, url: string) => {
        const trimmed = String(url ?? "").trim();
        if (!trimmed) return { ok: false as const, error: "No webhook URL" };

        try {
            await sendCodeForwardWebhook(trimmed, "nitortestcode00000");
            return { ok: true as const };
        } catch (err) {
            return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
        }
    });

    ipcMain.handle("log:tail", () => getTail());

    ipcMain.handle("app:openExternal", (_event, url: string) => {
        const target = String(url ?? "");
        if (/^https:\/\//i.test(target)) void shell.openExternal(target);
    });

    ipcMain.on("win:minimize", () => mainWindow?.minimize());

    ipcMain.on("win:maximize", () => {
        if (!mainWindow) return;
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        else mainWindow.maximize();
    });

    ipcMain.on("win:close", () => mainWindow?.close());

    ipcMain.on("app:quit", () => {
        quitting = true;
        app.quit();
    });
}

// Remove Chromium's AutomationControlled fingerprint. Blink exposes it below
// the JS layer we can shim, and hCaptcha reads it as part of its risk score.
// Must be set before whenReady, or the runtime has already read the flag set.
app.commandLine.appendSwitch("disable-blink-features", "AutomationControlled");

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on("second-instance", () => revealWindow());

    void app.whenReady().then(() => {
        // Without this Windows labels notifications "electron.app.Electron".
        app.setAppUserModelId("com.nitor.engine");

        // No terminal is attached in the packaged app, so ANSI output is noise.
        setConsoleOutput(isDev);
        setLogFile(join(app.getPath("userData"), "nitor.log"));
        logBus.on("entry", queueLog);

        const store = readStore();
        config = store.config;
        prefs = store.prefs;
        encryptionAvailable = store.encrypted;
        setCaptchaExtension(config.captcha.extensionPath);

        registerIpc();
        createWindow();
        createTray();

        // A stale build number is the loudest automation signal Discord has, so
        // the live value replaces the stored one even when it reads lower: the
        // config may hold a number from a client release that no longer exists.
        // Auto-start waits on it because GiftEngine reads the build number once
        // when it is constructed, and would otherwise connect on exactly the
        // stale fingerprint this lookup exists to replace.
        void refreshFingerprint()
            .then(({ buildNumber }) => {
                if (buildNumber) config.clientBuildNumber = buildNumber;
            })
            .finally(() => {
                if (prefs.autoStartSniping) startEngine();
            });

        app.on("activate", () => {
            if (BrowserWindow.getAllWindows().length === 0) createWindow();
            else revealWindow();
        });
    });

    app.on("window-all-closed", () => {
        if (process.platform !== "darwin") app.quit();
    });

    app.on("before-quit", () => {
        quitting = true;
        joiner?.stop();
        stopEngine();
    });
}
