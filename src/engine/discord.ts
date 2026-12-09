import * as log from "./logger.js";
// Type-only, so this does not create a runtime cycle with session.ts.
import type { AccountSession } from "./session.js";

export const DISCORD_API = "https://discord.com/api/v9";

const LOGIN_URL = "https://discord.com/login";
const CHROME_VERSIONS_URL =
    "https://versionhistory.googleapis.com/v1/chrome/platforms/win64/channels/stable/versions";

/**
 * Chrome major that every outgoing fingerprint claims. Mutable because a
 * hardcoded version is what made the old fingerprint rot: this shipped as 131
 * while stable Chrome was 159, which no real user runs and Discord's own client
 * would never report. refreshFingerprint() moves it forward at startup.
 */
let chromeMajor = "159";

export function chromeVersion() {
    return `${chromeMajor}.0.0.0`;
}

/**
 * One function instead of a const, so REST, the gateway identify and the
 * Electron captcha window cannot disagree. hCaptcha binds a token to the user
 * agent that solved it, so a mismatch between the solver window and the REST
 * call silently invalidates every token.
 */
export function userAgent() {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion()} Safari/537.36`;
}

/** The GREASE brand is cosmetic and rotates per release; the versions are what must match the UA. */
export function secChUa() {
    return `"Not)A;Brand";v="8", "Chromium";v="${chromeMajor}", "Google Chrome";v="${chromeMajor}"`;
}

/** Shared by the gateway identify and the REST headers, so one account presents one fingerprint. */
export function clientProperties(buildNumber: number) {
    return {
        os: "Windows",
        browser: "Chrome",
        device: "",
        system_locale: "en-US",
        browser_user_agent: userAgent(),
        browser_version: chromeVersion(),
        os_version: "10",
        referrer: "",
        referring_domain: "",
        referrer_current: "",
        referring_domain_current: "",
        release_channel: "stable",
        client_build_number: buildNumber,
        client_event_source: null,
    };
}

async function getText(url: string, timeoutMs: number) {
    const response = await fetch(url, {
        headers: { "User-Agent": userAgent() },
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
}

/**
 * Current build number from Discord's live client.
 *
 * Read from sentry.<hash>.js, which is ~4 KB and carries the same value as the
 * main bundle. The login page lists ~370 scripts and web.<hash>.js alone is
 * 13 MB, so both the script list and that bundle are only touched if the cheap
 * path misses.
 */
export async function fetchBuildNumber(): Promise<number | null> {
    const readNumber = (raw: string, pattern: RegExp) => {
        const match = raw.match(pattern);
        if (!match) return null;
        const value = Number(match[1]);
        // Build numbers are six digits today; the floor just rejects a stray
        // short match rather than asserting any particular length.
        return Number.isInteger(value) && value > 100_000 ? value : null;
    };

    let html: string;
    try {
        html = await getText(LOGIN_URL, 10_000);
    } catch (err) {
        log.warn("Discord", `Build number lookup could not load the login page: ${describe(err)}`);
        return null;
    }

    const sentry = html.match(/\/assets\/sentry\.[0-9a-f]+\.js/)?.[0];
    if (sentry) {
        try {
            const build = readNumber(
                await getText(`https://discord.com${sentry}`, 10_000),
                /"buildNumber"\s*,\s*"(\d+)"/,
            );
            if (build) return build;
            log.warn("Discord", "sentry bundle no longer carries the build number, falling back to the main bundle");
        } catch (err) {
            log.warn("Discord", `sentry bundle unreadable: ${describe(err)}`);
        }
    }

    const web = html.match(/\/assets\/web\.[0-9a-f]+\.js/)?.[0];
    if (!web) {
        log.warn("Discord", "Could not find a build number in Discord's client assets");
        return null;
    }

    try {
        // ~13 MB, hence the longer timeout and why this is the fallback.
        const build = readNumber(
            await getText(`https://discord.com${web}`, 45_000),
            /buildNumber:\s*"(\d+)"/,
        );
        if (build) return build;
    } catch (err) {
        log.warn("Discord", `Main bundle unreadable: ${describe(err)}`);
        return null;
    }

    log.warn("Discord", "Could not find a build number in Discord's client assets");
    return null;
}

/** Current stable Chrome major, from Google's own version history. */
async function fetchChromeMajor(): Promise<string | null> {
    try {
        const response = await fetch(CHROME_VERSIONS_URL, { signal: AbortSignal.timeout(10_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const body = (await response.json()) as { versions?: { version?: string; }[]; };
        const major = body.versions?.[0]?.version?.split(".")[0];
        if (!major || !/^\d{2,4}$/.test(major)) return null;

        // Never move backwards: a malformed or rolled-back answer should not
        // make the fingerprint older than what ships here.
        return Number(major) >= Number(chromeMajor) ? major : null;
    } catch (err) {
        log.warn("Discord", `Chrome version lookup failed: ${describe(err)}`);
        return null;
    }
}

/**
 * Pulls both halves of the fingerprint forward at startup. Each half fails
 * soft: a lookup that cannot complete leaves the shipped default in place
 * rather than blocking the run.
 */
export async function refreshFingerprint(): Promise<{ buildNumber: number | null; }> {
    const [buildNumber, major] = await Promise.all([fetchBuildNumber(), fetchChromeMajor()]);

    if (major && major !== chromeMajor) {
        log.info("Discord", `Chrome fingerprint ${chromeMajor} -> ${major}`);
        chromeMajor = major;
    }

    if (buildNumber) log.info("Discord", `Live client build number: ${buildNumber}`);

    return { buildNumber };
}

function describe(err: unknown) {
    return err instanceof Error ? err.message : String(err);
}

export interface SelfUser {
    id: string;
    username: string;
    globalName: string | null;
    discriminator: string;
    avatarUrl: string | null;
    /** Discord refuses a range of actions on accounts missing either of these. */
    emailVerified: boolean;
    hasPhone: boolean;
}

/**
 * Confirms a token works and names the account behind it, so the UI can show
 * who a row belongs to instead of a masked string.
 */
export async function fetchSelf(
    session: AccountSession,
): Promise<{ ok: true; user: SelfUser; } | { ok: false; error: string; }> {
    try {
        const response = await session.fetch(`${DISCORD_API}/users/@me`, {
            signal: AbortSignal.timeout(10_000),
        });

        if (response.status === 401) return { ok: false, error: "Invalid token" };
        if (response.status === 429) return { ok: false, error: "Rate limited, try again shortly" };
        if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };

        const body = (await response.json()) as any;

        return {
            ok: true,
            user: {
                id: String(body.id ?? ""),
                username: String(body.username ?? "?"),
                globalName: body.global_name ?? null,
                discriminator: String(body.discriminator ?? "0"),
                avatarUrl: body.id && body.avatar
                    ? `https://cdn.discordapp.com/avatars/${body.id}/${body.avatar}.png?size=64`
                    : null,
                emailVerified: body.verified === true,
                hasPhone: typeof body.phone === "string" && body.phone.length > 0,
            },
        };
    } catch (err) {
        return { ok: false, error: describe(err) };
    }
}

/**
 * Discord's own web client sends all of these on every REST call. A user token
 * request missing the Sec-* set is an obvious automation signal, because every
 * real browser attaches them and none of them can be turned off.
 *
 * Accept-Encoding is deliberately absent: undici sets and negotiates it itself,
 * and overriding it here yields a body it will not transparently decompress.
 */
export function authHeaders(token: string, buildNumber: number): Record<string, string> {
    return {
        Authorization: token,
        Accept: "*/*",
        "Content-Type": "application/json",
        "User-Agent": userAgent(),
        "X-Super-Properties": Buffer.from(
            JSON.stringify(clientProperties(buildNumber)),
        ).toString("base64"),
        "X-Discord-Locale": "en-US",
        "X-Discord-Timezone": "America/New_York",
        "Accept-Language": "en-US,en;q=0.9",
        Origin: "https://discord.com",
        Referer: "https://discord.com/channels/@me",
        "Sec-Ch-Ua": secChUa(),
        "Sec-Ch-Ua-Mobile": "?0",
        "Sec-Ch-Ua-Platform": '"Windows"',
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
    };
}
