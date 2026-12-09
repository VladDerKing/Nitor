import WebSocket from "ws";

import { clientProperties } from "./discord.js";
import * as log from "./logger.js";
import type { AccountSession } from "./session.js";

const GATEWAY_URL = "wss://gateway.discord.gg/?v=10&encoding=json";

const OP_DISPATCH = 0;
const OP_HEARTBEAT = 1;
const OP_IDENTIFY = 2;
const OP_RESUME = 6;
const OP_RECONNECT = 7;
const OP_INVALID_SESSION = 9;
const OP_HELLO = 10;
const OP_HEARTBEAT_ACK = 11;

const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

interface GatewayPayload {
    op: number;
    d?: any;
    s?: number | null;
    t?: string | null;
}

/**
 * `closed` is terminal: a fatal close code, so the token or config is wrong and
 * no reconnect is scheduled. `reconnecting` always has a retry pending.
 */
export type GatewayState = "idle" | "connecting" | "open" | "ready" | "reconnecting" | "closed";

export interface GatewayCallbacks {
    onDispatch: (event: string, data: any) => void;
    onReady: (userId: string, username: string, guildCount: number) => void;
    onState: (state: GatewayState, detail?: string) => void;
    onClose: () => void;
}

export class DiscordGateway {
    private session: AccountSession;
    private label: string;
    private presence: string;
    private callbacks: GatewayCallbacks;

    private ws: WebSocket | null = null;
    private heartbeatTimeout: ReturnType<typeof setTimeout> | null = null;
    private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
    private heartbeatAcked = true;
    private seq: number | null = null;
    private sessionId: string | null = null;
    private resumeUrl: string | null = null;
    private userId: string | null = null;
    private destroyed = false;
    private reconnectAttempts = 0;
    private state: GatewayState = "idle";

    /**
     * Takes the session rather than a token and a build number, so the socket
     * cannot end up on a different identity or route than the REST calls for
     * the same account.
     */
    constructor(
        session: AccountSession,
        presence: string,
        callbacks: GatewayCallbacks,
    ) {
        this.session = session;
        this.label = session.label;
        this.presence = presence;
        this.callbacks = callbacks;
    }

    connect() {
        if (this.destroyed) return;

        // A socket from a previous attempt must stop firing handlers, or its
        // close event schedules a second reconnect and the sockets multiply.
        this.teardownSocket();

        const url = this.connectUrl();
        log.info(this.label, this.sessionId ? "Reconnecting to resume..." : "Connecting to gateway...");
        this.setState("connecting");

        // `ws` cannot use undici's dispatcher, so the proxy arrives here as a
        // classic agent. Without it the socket would leave directly while this
        // account's REST calls went through the proxy, splitting one identity
        // across two addresses.
        const ws = new WebSocket(url, {
            agent: this.session.transport?.wsAgent,
        });
        this.ws = ws;
        this.heartbeatAcked = true;

        ws.on("open", () => {
            if (this.ws !== ws) return;
            log.info(this.label, "Gateway socket open");
            this.setState("open");
        });

        ws.on("message", (raw: WebSocket.Data) => {
            if (this.ws !== ws) return;
            try {
                this.handlePayload(JSON.parse(raw.toString()) as GatewayPayload, ws);
            } catch (err) {
                log.error(this.label, `Bad gateway message: ${err instanceof Error ? err.message : String(err)}`);
            }
        });

        ws.on("close", (code: number, reason: Buffer) => {
            if (this.ws !== ws) return;
            this.stopHeartbeat();

            if (this.destroyed) return;

            log.warn(this.label, `Gateway closed: ${code} ${reason.toString() || "-"}`);

            if (FATAL_CLOSE_CODES.has(code)) {
                log.error(this.label, `Fatal close code ${code}. Check the token and config. Not reconnecting.`);
                this.setState("closed", code === 4004 ? "Invalid token" : `Close code ${code}`);
                this.callbacks.onClose();
                return;
            }

            this.scheduleReconnect();
        });

        ws.on("error", (err: Error) => {
            if (this.ws !== ws) return;
            log.error(this.label, `Socket error: ${err.message}`);
        });
    }

    destroy() {
        this.destroyed = true;
        this.stopHeartbeat();
        this.teardownSocket();
        this.state = "idle";
    }

    getUserId() {
        return this.userId;
    }

    /** Component interactions are rejected without the session that owns them. */
    getSessionId() {
        return this.sessionId;
    }

    getState() {
        return this.state;
    }

    private setState(state: GatewayState, detail?: string) {
        this.state = state;
        this.callbacks.onState(state, detail);
    }

    /**
     * Discord's `resume_gateway_url` arrives bare, with no query string, so the
     * version and encoding have to be put back or the resume connects on the
     * wrong API version.
     */
    private connectUrl() {
        if (!this.resumeUrl) return GATEWAY_URL;

        try {
            const url = new URL(this.resumeUrl);
            url.searchParams.set("v", "10");
            url.searchParams.set("encoding", "json");
            return url.toString();
        } catch {
            return GATEWAY_URL;
        }
    }

    private teardownSocket() {
        if (!this.ws) return;

        const ws = this.ws;
        this.ws = null;
        ws.removeAllListeners();
        try {
            ws.close(1000);
        } catch {
            // Already closing or closed.
        }
    }

    private send(payload: GatewayPayload) {
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(payload));
        }
    }

    private handlePayload(payload: GatewayPayload, ws: WebSocket) {
        switch (payload.op) {
            case OP_HELLO:
                this.onHello(payload.d, ws);
                break;
            case OP_DISPATCH:
                this.onDispatch(payload);
                break;
            case OP_HEARTBEAT_ACK:
                this.heartbeatAcked = true;
                break;
            case OP_HEARTBEAT:
                this.sendHeartbeat();
                break;
            case OP_RECONNECT:
                log.info(this.label, "Server requested reconnect");
                ws.close(4000);
                break;
            case OP_INVALID_SESSION:
                this.onInvalidSession(payload.d === true, ws);
                break;
        }
    }

    private onHello(data: { heartbeat_interval: number }, ws: WebSocket) {
        this.startHeartbeat(data.heartbeat_interval, ws);

        if (this.sessionId && this.seq !== null) {
            this.sendResume();
        } else {
            this.sendIdentify();
        }
    }

    private onDispatch(payload: GatewayPayload) {
        if (payload.s != null) this.seq = payload.s;

        const event = payload.t;
        if (!event) return;

        if (event === "READY") {
            const { session_id, resume_gateway_url, user, guilds } = payload.d ?? {};
            this.sessionId = session_id ?? null;
            this.resumeUrl = resume_gateway_url ?? null;
            this.userId = user?.id ?? null;
            this.reconnectAttempts = 0;

            const tag = user?.discriminator && user.discriminator !== "0"
                ? `${user.username}#${user.discriminator}`
                : user?.username ?? "?";
            const guildCount = Array.isArray(guilds) ? guilds.length : 0;

            log.success(this.label, `Logged in as ${tag} (${user?.id}) | ${guildCount} guilds`);
            this.setState("ready", tag);
            this.callbacks.onReady(user?.id ?? "", user?.username ?? "", guildCount);
            return;
        }

        if (event === "RESUMED") {
            log.success(this.label, "Session resumed");
            this.reconnectAttempts = 0;
            this.setState("ready");
            return;
        }

        this.callbacks.onDispatch(event, payload.d);
    }

    /**
     * Discord closes the socket right after op 9, so resuming over this socket
     * would silently do nothing. Closing it lets the reconnect path identify or
     * resume, decided by whether the session was kept.
     */
    private onInvalidSession(resumable: boolean, ws: WebSocket) {
        if (resumable && this.sessionId) {
            log.warn(this.label, "Invalid session (resumable), will resume on reconnect");
        } else {
            log.warn(this.label, "Invalid session, starting a fresh one");
            this.sessionId = null;
            this.seq = null;
            this.resumeUrl = null;
        }

        setTimeout(() => {
            if (this.destroyed || this.ws !== ws) return;
            ws.close(4000);
        }, 1000 + Math.random() * 4000);
    }

    private sendIdentify() {
        this.send({
            op: OP_IDENTIFY,
            d: {
                token: this.session.token,
                // Read out of Discord's own identify call on 2026-11-30. It
                // tracks client releases, and a stale value changes the shape
                // Discord sends READY in. To re-derive: fetch the web.<hash>.js
                // linked from /login and match /capabilities:(\d+)/.
                capabilities: 1767421,
                properties: clientProperties(this.session.buildNumber),
                presence: {
                    status: this.presence,
                    since: 0,
                    activities: [],
                    afk: false,
                },
                compress: false,
            },
        });
        log.info(this.label, "Identify sent");
    }

    private sendResume() {
        this.send({
            op: OP_RESUME,
            d: {
                token: this.session.token,
                session_id: this.sessionId,
                seq: this.seq,
            },
        });
        log.info(this.label, "Resume sent");
    }

    private sendHeartbeat() {
        this.send({ op: OP_HEARTBEAT, d: this.seq });
    }

    private startHeartbeat(intervalMs: number, ws: WebSocket) {
        this.stopHeartbeat();

        // Discord asks for a random offset on the first beat so reconnecting
        // clients do not all beat on the same tick.
        this.heartbeatTimeout = setTimeout(() => {
            if (this.destroyed || this.ws !== ws) return;

            this.heartbeatAcked = true;
            this.sendHeartbeat();

            this.heartbeatInterval = setInterval(() => {
                if (this.destroyed || this.ws !== ws) {
                    this.stopHeartbeat();
                    return;
                }

                if (!this.heartbeatAcked) {
                    log.warn(this.label, "Heartbeat not ACKed, zombie connection. Reconnecting...");
                    this.stopHeartbeat();
                    ws.close(4000);
                    return;
                }

                this.heartbeatAcked = false;
                this.sendHeartbeat();
            }, intervalMs);
        }, Math.random() * intervalMs);
    }

    private stopHeartbeat() {
        if (this.heartbeatTimeout !== null) {
            clearTimeout(this.heartbeatTimeout);
            this.heartbeatTimeout = null;
        }
        if (this.heartbeatInterval !== null) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = null;
        }
    }

    private scheduleReconnect() {
        const delay = Math.min(30_000, 1000 * Math.pow(2, this.reconnectAttempts));
        this.reconnectAttempts++;
        log.info(this.label, `Reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${this.reconnectAttempts})...`);
        this.setState("reconnecting", `Retry ${this.reconnectAttempts} in ${(delay / 1000).toFixed(0)}s`);

        setTimeout(() => {
            if (!this.destroyed) this.connect();
        }, delay);
    }
}
