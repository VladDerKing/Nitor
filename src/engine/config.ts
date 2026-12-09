import { existsSync, readFileSync } from "fs";
import { randomUUID } from "crypto";
import { resolve } from "path";

import { type CaptchaProvider, isCaptchaProvider, isPaidFallbackProvider, type PaidFallbackProvider } from "./captcha.js";
import * as log from "./logger.js";
import { parseProxy } from "./proxy.js";

export interface AccountConfig {
    /** Stable key for UI rows. Optional in a hand-written config.json, filled in on load. */
    id: string;
    token: string;
    label: string;
    /**
     * Per account, not global: every account leaving from one address is the
     * loudest signal this tool gives off. Empty means a direct connection.
     */
    proxy: string;
}

export type DetectorConfig = AccountConfig;
export type RedeemerConfig = AccountConfig;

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

/**
 * Auto joining runs on detector accounts only: detectors need to sit in many
 * servers to see gift links, while redeemers only ever hit the redeem endpoint.
 */
export interface JoinConfig {
    maxPerAccount: number;
    joinDelayMs: number;
    minMemberCount: number;
    autoVerify: boolean;
    onboardingPickAll: boolean;
    verifyDelayMs: number;
    verifyKeywords: string[];
}

/** Captcha solver credentials for getting detector joins past Discord's hCaptcha gate. */
export interface CaptchaConfig {
    provider: CaptchaProvider;
    apiKey: string;
    /** NopeCHA key, kept separate from apiKey so a NopeCHA key and a paid-API key can coexist for auto. */
    nopechaKey: string;
    /** URL of a running CaptchaHarvester instance (e.g. http://127.0.0.1:5000). */
    harvesterUrl: string;
    /**
     * Path to an unpacked captcha-solver browser extension (hektCaptcha,
     * NopeCHA, etc.) to load into the solver window. Lets a no-key extension
     * solve in-place, with no API key, on the account's own UA and proxy.
     * Empty disables it.
     */
    extensionPath: string;
    /**
     * In auto mode only: if set and the matching credentials are present, auto
     * falls through to this paid provider after the free layers fail. Never
     * charges unless the user opts in by picking a value here.
     */
    paidFallback: PaidFallbackProvider;
    maxAttempts: number;
}

export interface NitorConfig {
    detectors: DetectorConfig[];
    redeemers: RedeemerConfig[];
    webhook: string;
    /**
     * Discord webhook URL that re-posts every detected gift link as a chat
     * message. Point it at a private channel where another client (for example
     * the GiftEngine plugin on a main account) can pick up and redeem it.
     */
    forwardWebhook: string;
    /** When the forward webhook is set, skip the local redeemer pool. */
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

export const DEFAULT_VERIFY_KEYWORDS = [
    "verify", "accept", "agree", "rules", "continue", "enter", "start",
];

/**
 * Fallback for when the live lookup in refreshFingerprint() cannot reach
 * Discord. Observed 2026-11-30; it goes stale in weeks, so the live value wins
 * whenever it is available.
 */
export const DEFAULT_BUILD_NUMBER = 681709;
const PRESENCES: Presence[] = ["online", "idle", "dnd", "invisible"];

export function defaultConfig(): NitorConfig {
    return {
        detectors: [],
        redeemers: [],
        webhook: "",
        forwardWebhook: "",
        forwardOnly: false,
        verifyBeforeRedeem: false,
        redeemDelayMs: 0,
        maxQueueSize: 50,
        filters: {
            allowedGuildIds: [],
            blockedGuildIds: [],
            allowedChannelIds: [],
            blockedChannelIds: [],
            allowedUserIds: [],
            blockedUserIds: [],
            ignoreDetectorMessages: true,
        },
        join: {
            maxPerAccount: 10,
            joinDelayMs: 8000,
            minMemberCount: 1000,
            autoVerify: true,
            onboardingPickAll: true,
            verifyDelayMs: 3000,
            verifyKeywords: [...DEFAULT_VERIFY_KEYWORDS],
        },
        captcha: {
            provider: "auto",
            apiKey: "",
            nopechaKey: "",
            harvesterUrl: "",
            extensionPath: "",
            paidFallback: "",
            maxAttempts: 2,
        },
        presence: "invisible",
        clientBuildNumber: DEFAULT_BUILD_NUMBER,
    };
}

/** Falls back only when the key is absent, so an intentional 0 survives a save. */
function toNumber(value: unknown, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
    if (value === undefined || value === null || value === "") return fallback;

    const parsed = Math.floor(Number(value));
    if (!Number.isFinite(parsed)) return fallback;

    return Math.min(max, Math.max(min, parsed));
}

function toIdList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.map(entry => String(entry).trim()).filter(entry => /^\d+$/.test(entry));
}

function toAccounts(value: unknown, fallbackPrefix: string): AccountConfig[] {
    if (!Array.isArray(value)) return [];

    return value
        .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
        .map((entry, index) => ({
            id: typeof entry.id === "string" && entry.id ? entry.id : randomUUID(),
            token: typeof entry.token === "string" ? entry.token.trim() : "",
            label: typeof entry.label === "string" && entry.label.trim()
                ? entry.label.trim()
                : `${fallbackPrefix}-${index + 1}`,
            proxy: typeof entry.proxy === "string" ? entry.proxy.trim() : "",
        }));
}

/**
 * Coerces anything into a usable config without throwing. An account with a
 * blank token is kept rather than dropped, so a half-filled row in the GUI
 * survives a save and validateForStart is what reports it.
 */
export function normalizeConfig(raw: unknown): NitorConfig {
    const base = defaultConfig();
    if (typeof raw !== "object" || raw === null) return base;

    const input = raw as Record<string, any>;
    const filters = typeof input.filters === "object" && input.filters !== null ? input.filters : {};
    const join = typeof input.join === "object" && input.join !== null ? input.join : {};
    const captcha = typeof input.captcha === "object" && input.captcha !== null ? input.captcha : {};

    const keywords = Array.isArray(join.verifyKeywords)
        ? join.verifyKeywords.map((word: unknown) => String(word).trim().toLowerCase()).filter(Boolean)
        : [];

    return {
        detectors: toAccounts(input.detectors, "Detector"),
        redeemers: toAccounts(input.redeemers, "Redeemer"),
        webhook: typeof input.webhook === "string" ? input.webhook.trim() : "",
        forwardWebhook: typeof input.forwardWebhook === "string" ? input.forwardWebhook.trim() : "",
        forwardOnly: input.forwardOnly === true,
        verifyBeforeRedeem: input.verifyBeforeRedeem === true,
        redeemDelayMs: Math.max(0, Math.floor(Number(input.redeemDelayMs) || 0)),
        maxQueueSize: Math.min(500, Math.max(1, Math.floor(Number(input.maxQueueSize) || 50))),
        filters: {
            allowedGuildIds: toIdList(filters.allowedGuildIds),
            blockedGuildIds: toIdList(filters.blockedGuildIds),
            allowedChannelIds: toIdList(filters.allowedChannelIds),
            blockedChannelIds: toIdList(filters.blockedChannelIds),
            allowedUserIds: toIdList(filters.allowedUserIds),
            blockedUserIds: toIdList(filters.blockedUserIds),
            ignoreDetectorMessages: filters.ignoreDetectorMessages !== false,
        },
        join: {
            maxPerAccount: toNumber(join.maxPerAccount, 10, 1, 200),
            joinDelayMs: toNumber(join.joinDelayMs, 8000, 1000),
            minMemberCount: toNumber(join.minMemberCount, 1000, 0),
            autoVerify: join.autoVerify !== false,
            onboardingPickAll: join.onboardingPickAll !== false,
            verifyDelayMs: toNumber(join.verifyDelayMs, 3000, 0),
            verifyKeywords: keywords.length > 0 ? keywords : [...DEFAULT_VERIFY_KEYWORDS],
        },
        captcha: {
            provider: isCaptchaProvider(captcha.provider) ? captcha.provider : "auto",
            apiKey: typeof captcha.apiKey === "string" ? captcha.apiKey.trim() : "",
            nopechaKey: typeof captcha.nopechaKey === "string" ? captcha.nopechaKey.trim() : "",
            harvesterUrl: typeof captcha.harvesterUrl === "string" ? captcha.harvesterUrl.trim() : "",
            extensionPath: typeof captcha.extensionPath === "string" ? captcha.extensionPath.trim() : "",
            paidFallback: isPaidFallbackProvider(captcha.paidFallback) ? captcha.paidFallback : "",
            maxAttempts: toNumber(captcha.maxAttempts, 2, 1, 5),
        },
        presence: PRESENCES.includes(input.presence) ? input.presence : "invisible",
        clientBuildNumber: Math.floor(Number(input.clientBuildNumber) || DEFAULT_BUILD_NUMBER),
    };
}

export interface ValidateOptions {
    /**
     * Set by the queue service, where redeemers arrive at runtime from the
     * customer queue, so an empty list is the normal starting state rather
     * than a misconfiguration.
     */
    redeemersFromQueue?: boolean;
}

/** Everything that stops a run from starting. Empty array means good to go. */
export function validateForStart(config: NitorConfig, options: ValidateOptions = {}): string[] {
    const errors: string[] = [];

    if (config.detectors.length === 0) errors.push("Add at least one detector account.");
    if (config.redeemers.length === 0 && !config.forwardOnly && !options.redeemersFromQueue) {
        errors.push("Add at least one redeemer account, or enable forward-only.");
    }

    for (const detector of config.detectors) {
        if (!detector.token) errors.push(`Detector "${detector.label}" has no token.`);
    }
    for (const redeemer of config.redeemers) {
        if (!redeemer.token) errors.push(`Redeemer "${redeemer.label}" has no token.`);
    }

    // Caught here rather than mid-run, because the alternative to a refused
    // start is a run that quietly leaves from the user's own address.
    for (const account of [...config.detectors, ...config.redeemers]) {
        if (!account.proxy) continue;

        const parsed = parseProxy(account.proxy);
        if (!parsed.ok) errors.push(`"${account.label}" proxy: ${parsed.error}`);
    }

    const isDiscordWebhook = (raw: string) => {
        try {
            const url = new URL(raw);
            const host = url.hostname;
            return url.protocol === "https:"
                && url.pathname.startsWith("/api/webhooks/")
                && (host === "discord.com" || host === "discordapp.com" || host === "ptb.discord.com" || host === "canary.discord.com");
        } catch {
            return false;
        }
    };

    if (config.webhook && !isDiscordWebhook(config.webhook)) {
        errors.push("Webhook must be a https Discord webhook URL.");
    }

    if (config.forwardWebhook && !isDiscordWebhook(config.forwardWebhook)) {
        errors.push("Forward webhook must be a https Discord webhook URL.");
    }

    if (config.forwardOnly && !config.forwardWebhook) {
        errors.push("Forward-only is on, but no forward webhook URL is set.");
    }

    return errors;
}

/** CLI entry path. Exits the process on a bad config, which is why the GUI uses normalizeConfig instead. */
export function loadConfig(dir?: string, options: ValidateOptions = {}): NitorConfig {
    const configPath = resolve(dir ?? process.cwd(), "config.json");

    if (!existsSync(configPath)) {
        log.error("Config", `config.json not found at ${configPath}\nCopy config.example.json to config.json and fill in your tokens.`);
        process.exit(1);
    }

    let raw: unknown;
    try {
        raw = JSON.parse(readFileSync(configPath, "utf-8"));
    } catch (err) {
        log.error("Config", `Failed to parse config.json: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    }

    const config = normalizeConfig(raw);
    const errors = validateForStart(config, options);

    if (errors.length > 0) {
        for (const message of errors) log.error("Config", message);
        process.exit(1);
    }

    return config;
}
