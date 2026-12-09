import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { app, safeStorage } from "electron";

import { normalizeConfig, type NitorConfig } from "../engine/config.js";
import * as log from "../engine/logger.js";

export interface AppPrefs {
    minimizeToTray: boolean;
    notifyOnClaim: boolean;
    soundOnClaim: boolean;
    autoStartSniping: boolean;
}

export interface StoreShape {
    config: NitorConfig;
    prefs: AppPrefs;
    /** False when the OS keyring refused, so the UI can warn that tokens sit in plaintext. */
    encrypted: boolean;
}

const FILE_VERSION = 1;
const ENCRYPTED_PREFIX = "enc:v1:";

export function defaultPrefs(): AppPrefs {
    return {
        minimizeToTray: true,
        notifyOnClaim: true,
        soundOnClaim: true,
        autoStartSniping: false,
    };
}

function storePath() {
    return join(app.getPath("userData"), "nitor.config.json");
}

function canEncrypt() {
    try {
        return safeStorage.isEncryptionAvailable();
    } catch {
        return false;
    }
}

/**
 * Tokens are wrapped one by one rather than encrypting the whole file, so
 * labels, filters and settings stay readable and hand-editable on disk.
 */
function sealToken(plain: string): string {
    if (!plain) return "";
    if (!canEncrypt()) return plain;

    try {
        return ENCRYPTED_PREFIX + safeStorage.encryptString(plain).toString("base64");
    } catch (err) {
        log.warn("Store", `Could not encrypt token: ${err instanceof Error ? err.message : String(err)}`);
        return plain;
    }
}

function openToken(stored: string): string {
    if (!stored) return "";
    if (!stored.startsWith(ENCRYPTED_PREFIX)) return stored;

    const payload = stored.slice(ENCRYPTED_PREFIX.length);

    try {
        return safeStorage.decryptString(Buffer.from(payload, "base64"));
    } catch {
        // Wrong Windows account, a reinstalled OS, or a copied config file.
        log.error("Store", "A stored token could not be decrypted and was cleared. Re-enter it.");
        return "";
    }
}

function mapTokens(config: NitorConfig, transform: (token: string) => string): NitorConfig {
    return {
        ...config,
        detectors: config.detectors.map(account => ({ ...account, token: transform(account.token) })),
        redeemers: config.redeemers.map(account => ({ ...account, token: transform(account.token) })),
    };
}

export function readStore(): StoreShape {
    const path = storePath();
    const encrypted = canEncrypt();

    if (!existsSync(path)) {
        return { config: normalizeConfig(null), prefs: defaultPrefs(), encrypted };
    }

    let raw: any;
    try {
        raw = JSON.parse(readFileSync(path, "utf-8"));
    } catch (err) {
        log.error("Store", `Could not read ${path}: ${err instanceof Error ? err.message : String(err)}`);
        return { config: normalizeConfig(null), prefs: defaultPrefs(), encrypted };
    }

    const config = mapTokens(normalizeConfig(raw.config ?? raw), openToken);
    const prefs: AppPrefs = { ...defaultPrefs(), ...(typeof raw.prefs === "object" && raw.prefs !== null ? raw.prefs : {}) };

    return { config, prefs, encrypted };
}

export function writeStore(config: NitorConfig, prefs: AppPrefs) {
    const path = storePath();
    mkdirSync(dirname(path), { recursive: true });

    const payload = {
        version: FILE_VERSION,
        encrypted: canEncrypt(),
        config: mapTokens(normalizeConfig(config), sealToken),
        prefs,
    };

    // Written aside and moved into place, so a crash mid-write cannot leave a
    // truncated config that loses every token.
    const temp = `${path}.tmp`;
    writeFileSync(temp, JSON.stringify(payload, null, 2), "utf-8");
    renameSync(temp, path);
}

/** Pulls tokens out of a plain config.json from the console version. */
export function importLegacyConfig(path: string): NitorConfig {
    const raw = JSON.parse(readFileSync(path, "utf-8"));
    return normalizeConfig(raw);
}
