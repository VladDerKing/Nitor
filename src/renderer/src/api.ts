export type LogLevel = "info" | "success" | "warn" | "error" | "claim";

export interface LogEntry {
    id: number;
    at: number;
    level: LogLevel;
    tag: string;
    msg: string;
}

export type GatewayState = "idle" | "connecting" | "open" | "ready" | "reconnecting" | "closed";

export interface EngineStats {
    detected: number;
    claimed: number;
    failed: number;
    skipped: number;
    queued: number;
    startedAt: number | null;
}

export interface DetectorStatus {
    id: string;
    label: string;
    state: GatewayState;
    detail?: string;
    username?: string;
    guildCount?: number;
}

export type ClaimResult = "claimed" | "failed" | "skipped";

export interface ClaimEvent {
    id: number;
    at: number;
    code: string;
    result: ClaimResult;
    detectorLabel: string;
    redeemerLabel: string;
    authorName: string;
    giftName: string | null;
    elapsedMs: number;
    error?: string;
}

export interface AccountConfig {
    id: string;
    token: string;
    label: string;
    /** Empty means this account connects directly. */
    proxy: string;
}

export interface FilterConfig {
    allowedGuildIds: string[];
    blockedGuildIds: string[];
    allowedChannelIds: string[];
    blockedChannelIds: string[];
    allowedUserIds: string[];
    blockedUserIds: string[];
    ignoreDetectorMessages: boolean;
}

export type Presence = "online" | "idle" | "dnd" | "invisible";

export interface JoinConfig {
    maxPerAccount: number;
    joinDelayMs: number;
    minMemberCount: number;
    autoVerify: boolean;
    onboardingPickAll: boolean;
    verifyDelayMs: number;
    verifyKeywords: string[];
}

export type JoinOutcome = "joined" | "failed" | "skipped" | "would-join";

export interface JoinEvent {
    id: number;
    at: number;
    accountLabel: string;
    guildId: string;
    guildName: string;
    memberCount: number;
    outcome: JoinOutcome;
    gates: string[];
    error?: string;
}

export interface JoinProgress {
    running: boolean;
    dryRun: boolean;
    accountLabel: string | null;
    accountsDone: number;
    accountsTotal: number;
    joined: number;
    skipped: number;
    failed: number;
    startedAt: number | null;
}

export interface JoinHistoryRow {
    id: string;
    label: string;
    userId: string | null;
    username?: string;
    count: number;
    error?: string;
}

export type CaptchaProvider = "auto" | "nitor" | "nopecha" | "harvester" | "capsolver" | "2captcha" | "anticaptcha" | "capmonster";
export type PaidFallbackProvider = "" | "nopecha" | "capsolver" | "2captcha" | "anticaptcha" | "capmonster";

export interface CaptchaConfig {
    provider: CaptchaProvider;
    apiKey: string;
    nopechaKey: string;
    harvesterUrl: string;
    extensionPath: string;
    paidFallback: PaidFallbackProvider;
    maxAttempts: number;
}

export interface NitorConfig {
    detectors: AccountConfig[];
    redeemers: AccountConfig[];
    webhook: string;
    forwardWebhook: string;
    forwardOnly: boolean;
    verifyBeforeRedeem: boolean;
    redeemDelayMs: number;
    maxQueueSize: number;
    filters: FilterConfig;
    join: JoinConfig;
    captcha: CaptchaConfig;
    presence: Presence;
    clientBuildNumber: number;
}

export interface AppPrefs {
    minimizeToTray: boolean;
    notifyOnClaim: boolean;
    soundOnClaim: boolean;
    autoStartSniping: boolean;
}

export interface SelfUser {
    id: string;
    username: string;
    globalName: string | null;
    discriminator: string;
    avatarUrl: string | null;
}

export type ValidateResult =
    | { ok: true; user: SelfUser; }
    | { ok: false; error: string; };

export interface RunState {
    running: boolean;
    stats: EngineStats;
    detectors: DetectorStatus[];
}

type Unsubscribe = () => void;

interface NitorApi {
    getConfig(): Promise<{ config: NitorConfig; prefs: AppPrefs; encrypted: boolean; version: string; }>;
    saveConfig(config: NitorConfig, prefs: AppPrefs): Promise<{ ok: boolean; error?: string; }>;
    importLegacy(): Promise<{ ok: boolean; canceled?: boolean; error?: string; config?: NitorConfig; }>;
    exportDetectors(detectors: AccountConfig[]): Promise<{
        ok: boolean;
        canceled?: boolean;
        error?: string;
        path?: string;
        count?: number;
    }>;

    start(): Promise<{ errors: string[]; }>;
    stop(): Promise<{ ok: boolean; }>;
    getState(): Promise<RunState>;

    discover(dryRun: boolean): Promise<{ errors: string[]; }>;
    discoverStop(): Promise<{ ok: boolean; }>;
    discoverState(): Promise<JoinProgress>;
    discoverHistory(): Promise<JoinHistoryRow[]>;
    discoverReset(rowId: string): Promise<{ ok: boolean; error?: string; }>;

    validateToken(token: string, proxy?: string): Promise<ValidateResult>;
    testForwardWebhook(url: string): Promise<{ ok: boolean; error?: string; }>;
    getLogTail(): Promise<LogEntry[]>;
    openExternal(url: string): Promise<void>;

    window: {
        minimize(): void;
        maximize(): void;
        close(): void;
        quit(): void;
    };

    on: {
        logBatch(cb: (entries: LogEntry[]) => void): Unsubscribe;
        stats(cb: (stats: EngineStats) => void): Unsubscribe;
        detectors(cb: (detectors: DetectorStatus[]) => void): Unsubscribe;
        claim(cb: (event: ClaimEvent) => void): Unsubscribe;
        running(cb: (running: boolean) => void): Unsubscribe;
        joinProgress(cb: (progress: JoinProgress) => void): Unsubscribe;
        join(cb: (event: JoinEvent) => void): Unsubscribe;
        maximized(cb: (maximized: boolean) => void): Unsubscribe;
    };
}

declare global {
    interface Window {
        nitor: NitorApi;
    }
}

export const api = window.nitor;
