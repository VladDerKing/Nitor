// Pinned to undici 6 on purpose: 7+ load a zstd decompressor at require time
// via zlib.createZstdDecompress, which Electron 33 (Node 20) does not have, and
// the app dies on load with "Cannot read properties of undefined (reading
// 'bind')". Raising this needs an Electron carrying Node 22 or newer.
import { fetch as undiciFetch, type RequestInit as UndiciRequestInit } from "undici";

import { authHeaders, secChUa, userAgent } from "./discord.js";
import * as log from "./logger.js";
import { createTransport, parseProxy, type ProxyTransport, type ParsedProxy } from "./proxy.js";

const COOKIE_URL = "https://discord.com/login";

export interface SessionInit {
    /** The account's stable config id, reused as its captcha partition name. */
    id: string;
    label: string;
    token: string;
    buildNumber: number;
    /** Raw proxy string from the config. Empty means a direct connection. */
    proxy?: string;
}

/**
 * Everything that makes one account's traffic look like one browser on one
 * machine: its proxy, its cookie jar and its headers.
 *
 * Cookies and the proxy belong to the same object on purpose. Discord's
 * `__dcfduid` is handed out per connection, so a jar primed on the local IP and
 * then replayed through a proxy is a worse signal than sending no cookie at
 * all: it says the same browser moved countries mid-session.
 */
export class AccountSession {
    readonly id: string;
    readonly label: string;
    readonly token: string;
    readonly transport: ProxyTransport | null;
    /** Kept so the captcha window can be put on the same proxy as the account. */
    readonly proxy: ParsedProxy | null;

    buildNumber: number;

    private jar = new Map<string, string>();
    private destroyed = false;

    private constructor(
        init: SessionInit,
        transport: ProxyTransport | null,
        proxy: ParsedProxy | null,
    ) {
        this.id = init.id;
        this.label = init.label;
        this.token = init.token;
        this.buildNumber = init.buildNumber;
        this.transport = transport;
        this.proxy = proxy;
    }

    /**
     * A bad proxy string fails the account instead of quietly falling back to a
     * direct connection, which would route a run the user believed was proxied
     * out of their own address.
     */
    static create(init: SessionInit): { ok: true; session: AccountSession; } | { ok: false; error: string; } {
        const raw = init.proxy?.trim() ?? "";
        if (!raw) return { ok: true, session: new AccountSession(init, null, null) };

        const parsed = parseProxy(raw);
        if (!parsed.ok) return { ok: false, error: parsed.error };

        return {
            ok: true,
            session: new AccountSession(init, createTransport(parsed.proxy), parsed.proxy),
        };
    }

    /** host:port of this account's proxy, or null when direct. Never includes credentials. */
    describeRoute() {
        return this.proxy?.label ?? "direct";
    }

    get cookie() {
        return [...this.jar].map(([name, value]) => `${name}=${value}`).join("; ");
    }

    headers(extra?: Record<string, string>): Record<string, string> {
        const headers = authHeaders(this.token, this.buildNumber);
        const cookie = this.cookie;
        if (cookie) headers.Cookie = cookie;
        return extra ? { ...headers, ...extra } : headers;
    }

    /**
     * Seeds the jar the way a browser does, with one unauthenticated navigation
     * to discord.com before any API call. Non-fatal: a run without cookies is
     * weaker but still works.
     */
    async primeCookies(): Promise<void> {
        try {
            const response = await this.send(COOKIE_URL, {
                headers: {
                    "User-Agent": userAgent(),
                    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "en-US,en;q=0.9",
                    "Sec-Ch-Ua": secChUa(),
                    "Sec-Ch-Ua-Mobile": "?0",
                    "Sec-Ch-Ua-Platform": '"Windows"',
                    "Sec-Fetch-Dest": "document",
                    "Sec-Fetch-Mode": "navigate",
                    "Sec-Fetch-Site": "none",
                    "Sec-Fetch-User": "?1",
                    "Upgrade-Insecure-Requests": "1",
                },
                signal: AbortSignal.timeout(15_000),
            });

            if (this.jar.size === 0) {
                log.warn(this.label, `No cookies came back from Discord (HTTP ${response.status})`);
                return;
            }

            log.info(this.label, `Session cookies ready via ${this.describeRoute()} (${[...this.jar.keys()].join(", ")})`);
        } catch (err) {
            log.warn(this.label, `Could not prime cookies via ${this.describeRoute()}: ${describe(err)}`);
        }
    }

    /** Authenticated request: account headers, cookie jar and proxy all applied. */
    fetch(url: string, init: UndiciRequestInit = {}): Promise<Response> {
        const extra = (init.headers ?? undefined) as Record<string, string> | undefined;
        return this.send(url, { ...init, headers: this.headers(extra) });
    }

    /**
     * Shared transport for both authenticated and priming requests. Uses
     * undici's own fetch rather than the global one so the dispatcher comes
     * from the same undici instance that built it; a ProxyAgent from this
     * package is not recognised by Node's built-in copy.
     */
    private async send(url: string, init: UndiciRequestInit): Promise<Response> {
        if (this.destroyed) throw new Error("Session already closed");

        const response = await undiciFetch(url, {
            ...init,
            ...(this.transport ? { dispatcher: this.transport.dispatcher } : {}),
        });

        this.absorb(response.headers.getSetCookie());

        return response as unknown as Response;
    }

    /** Keeps the jar current, since Discord adds cookies on API responses too. */
    private absorb(setCookies: string[]) {
        for (const line of setCookies) {
            const pair = line.split(";")[0] ?? "";
            const split = pair.indexOf("=");
            if (split <= 0) continue;

            const name = pair.slice(0, split).trim();
            const value = pair.slice(split + 1).trim();
            if (name) this.jar.set(name, value);
        }
    }

    /** Releases the proxy's sockets; a run that leaves them open leaks a pool per account. */
    async destroy() {
        if (this.destroyed) return;
        this.destroyed = true;

        try {
            await this.transport?.dispatcher.close();
        } catch {
            // Already closed or never connected.
        }
    }
}

/**
 * Builds one session per account, reporting the ones whose proxy could not be
 * used instead of starting them unproxied.
 */
export function createSessions(
    accounts: { id: string; label: string; token: string; proxy?: string; }[],
    buildNumber: number,
): { sessions: AccountSession[]; errors: string[]; } {
    const sessions: AccountSession[] = [];
    const errors: string[] = [];

    for (const account of accounts) {
        const made = AccountSession.create({
            id: account.id,
            label: account.label,
            token: account.token,
            buildNumber,
            proxy: account.proxy,
        });

        if (made.ok) sessions.push(made.session);
        else errors.push(`${account.label}: ${made.error}`);
    }

    return { sessions, errors };
}

function describe(err: unknown) {
    return err instanceof Error ? err.message : String(err);
}

export type { ParsedProxy };
