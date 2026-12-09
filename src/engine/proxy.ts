import type { Agent as HttpAgent } from "http";

import { HttpsProxyAgent } from "https-proxy-agent";
import { ProxyAgent, type Dispatcher } from "undici";

/**
 * Only CONNECT proxies. SOCKS is rejected by name rather than ignored, because
 * a proxy that is silently dropped sends every account straight out of the
 * local IP while the UI still shows a proxy configured, which is the worst
 * possible failure for this tool.
 */
const SUPPORTED_PROTOCOLS = new Set(["http:", "https:"]);

export interface ParsedProxy {
    /** Full URL including any credentials. Never logged. */
    url: string;
    /** host:port only, safe to log and to show in the UI. */
    label: string;
}

export type ProxyParse =
    | { ok: true; proxy: ParsedProxy; }
    | { ok: false; error: string; };

/**
 * Accepts the shapes proxy lists actually ship in:
 * `http://user:pass@host:port`, `host:port`, and the bare
 * `host:port:user:pass` quadruple.
 */
export function parseProxy(raw: string): ProxyParse {
    const text = raw.trim();
    if (!text) return { ok: false, error: "No proxy set" };

    let candidate = text;

    if (!candidate.includes("://")) {
        const parts = candidate.split(":");
        if (parts.length === 4) {
            const [host, port, user, pass] = parts;
            candidate = `http://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
        } else {
            candidate = `http://${candidate}`;
        }
    }

    let url: URL;
    try {
        url = new URL(candidate);
    } catch {
        return { ok: false, error: `Not a usable proxy: ${text}` };
    }

    if (!SUPPORTED_PROTOCOLS.has(url.protocol)) {
        const scheme = url.protocol.replace(":", "");
        return { ok: false, error: `${scheme} proxies are not supported, use http or https` };
    }

    if (!url.hostname || !url.port) {
        return { ok: false, error: "A proxy needs both a host and a port" };
    }

    return { ok: true, proxy: { url: url.toString(), label: `${url.hostname}:${url.port}` } };
}

/**
 * REST and the gateway need different objects for the same proxy: undici's
 * fetch takes a Dispatcher, while `ws` only accepts a classic http.Agent.
 */
export interface ProxyTransport {
    dispatcher: Dispatcher;
    wsAgent: HttpAgent;
    label: string;
}

export function createTransport(proxy: ParsedProxy): ProxyTransport {
    return {
        dispatcher: new ProxyAgent({ uri: proxy.url }),
        wsAgent: new HttpsProxyAgent(proxy.url) as unknown as HttpAgent,
        label: proxy.label,
    };
}

export function proxyCredentials(proxy: ParsedProxy): { username: string; password: string; } | null {
    const url = new URL(proxy.url);
    if (!url.username) return null;
    return {
        username: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
    };
}
