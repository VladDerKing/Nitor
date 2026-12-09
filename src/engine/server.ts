import { createServer, type IncomingMessage, type ServerResponse } from "http";
import { randomUUID } from "crypto";

import { type NitorConfig, validateForStart } from "./config.js";
import { refreshFingerprint } from "./discord.js";
import { initJoinedStore } from "./joinedStore.js";
import * as log from "./logger.js";
import { GiftEngine, type ClaimEvent } from "./engine.js";

interface QueueEntry {
    id: string;
    token: string;
    proxy: string;
    claimsRemaining: number;
    claimsReceived: number;
    position: number;
    joinedAt: number;
    callback?: string;
    callbackSecret?: string;
}

interface ClaimRecord {
    entryId: string;
    code: string;
    giftName: string | null;
    at: number;
}

const CALLBACK_ATTEMPTS = 5;
const CALLBACK_BACKOFF_MS = 2000;

interface QueueSync {
    /** Store API root, e.g. https://store.example/api/claims */
    base: string;
    secret: string;
}

let config: NitorConfig;
let engine: GiftEngine | null = null;
let queue: QueueEntry[] = [];
let claims: ClaimRecord[] = [];
let apiToken = "";
let sync: QueueSync | null = null;
let syncTimer: ReturnType<typeof setInterval> | null = null;

/** Entry id whose token is currently loaded as the redeemer, or null. */
let redeemerId: string | null = null;

function json(res: ServerResponse, status: number, body: unknown) {
    const payload = JSON.stringify(body);
    res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
    res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    return Buffer.concat(chunks).toString("utf-8");
}

function auth(req: IncomingMessage): boolean {
    if (!apiToken) return true;
    const header = req.headers.authorization ?? "";
    return header === `Bearer ${apiToken}`;
}

/**
 * The customer has already received the gift by the time this runs, so a
 * dropped callback means they paid a credit and got no record of it. The store
 * keys its claim rows on the gift code, so a resend is counted once however
 * many times it arrives.
 */
async function postCallback(entry: QueueEntry, code: string, giftName: string | null) {
    const body = JSON.stringify({
        entryId: entry.id,
        secret: entry.callbackSecret ?? "",
        code,
        giftName,
        claimsRemaining: entry.claimsRemaining,
        claimsReceived: entry.claimsReceived,
    });

    for (let attempt = 1; attempt <= CALLBACK_ATTEMPTS; attempt++) {
        try {
            const response = await fetch(entry.callback!, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(entry.callbackSecret ? { Authorization: `Bearer ${entry.callbackSecret}` } : {}),
                },
                body,
                signal: AbortSignal.timeout(10_000),
            });

            if (response.ok) return;

            // The store rejected the claim outright; resending cannot help.
            if (response.status === 403 || response.status === 400) {
                log.error("Server", `Callback refused for ${entry.id}: HTTP ${response.status}`);
                return;
            }

            log.warn("Server", `Callback for ${entry.id} returned HTTP ${response.status} (${attempt}/${CALLBACK_ATTEMPTS})`);
        } catch (err) {
            log.warn("Server", `Callback failed for ${entry.id} (${attempt}/${CALLBACK_ATTEMPTS}): ${err instanceof Error ? err.message : String(err)}`);
        }

        if (attempt < CALLBACK_ATTEMPTS) {
            await new Promise(resolve => setTimeout(resolve, CALLBACK_BACKOFF_MS * attempt));
        }
    }

    log.error("Server", `Callback for ${entry.id} gave up after ${CALLBACK_ATTEMPTS} attempts: code ${code} is unrecorded`);
}

/**
 * Pulls the queue from the store, which owns it. Polling rather than taking a
 * push means the service needs no inbound route from the web host and recovers
 * on its own after either side restarts.
 */
async function pullQueue() {
    if (!sync) return;

    let payload: { queue?: unknown; };
    try {
        const response = await fetch(`${sync.base}/queue`, {
            headers: { Authorization: `Bearer ${sync.secret}` },
            signal: AbortSignal.timeout(15_000),
        });

        if (!response.ok) {
            log.warn("Server", `Queue pull returned HTTP ${response.status}`);
            return;
        }

        payload = await response.json() as { queue?: unknown; };
    } catch (err) {
        log.warn("Server", `Queue pull failed: ${err instanceof Error ? err.message : String(err)}`);
        return;
    }

    if (!Array.isArray(payload.queue)) {
        log.warn("Server", "Queue pull returned no queue array");
        return;
    }

    const next: QueueEntry[] = [];

    for (const raw of payload.queue as Array<Record<string, unknown>>) {
        const id = String(raw.id ?? "").trim();
        const token = String(raw.token ?? "").trim();
        const remaining = Math.floor(Number(raw.claims) || 0);
        if (!id || !token || remaining <= 0) continue;

        const known = queue.find(e => e.id === id);
        next.push({
            id,
            token,
            proxy: String(raw.proxy ?? known?.proxy ?? "").trim(),
            // The store counts claims it has recorded, so its remaining figure
            // is the one that survives a restart on either side.
            claimsRemaining: remaining,
            claimsReceived: known?.claimsReceived ?? 0,
            position: next.length + 1,
            joinedAt: known?.joinedAt ?? Date.now(),
            callback: `${sync.base}/callback`,
            callbackSecret: typeof raw.callbackSecret === "string" ? raw.callbackSecret : undefined,
        });
    }

    const changed = next.length !== queue.length || next.some((e, i) => queue[i]?.id !== e.id || queue[i]?.claimsRemaining !== e.claimsRemaining);
    queue = next;

    if (changed) log.info("Server", `Queue synced: ${queue.length} entry(s)`);
    syncRedeemer();
}

/** The entry that owns every claim right now: the head of the queue. */
function head(): QueueEntry | undefined {
    return queue.find(e => e.claimsRemaining > 0);
}

/**
 * The queue is FIFO and the page promises a position, so exactly one account is
 * ever loaded as a redeemer: whoever is at the head. A pool of all queued
 * accounts would round-robin and hand gifts to whoever came up next in the
 * rotation, which is not the order the customer was shown.
 */
function syncRedeemer() {
    const entry = head();
    const configs = entry
        ? [{ id: entry.id, token: entry.token, label: entry.id, proxy: entry.proxy }]
        : [];

    if (redeemerId === (entry?.id ?? null)) return;
    redeemerId = entry?.id ?? null;

    config.redeemers = configs;
    engine?.setRedeemers(configs);
}

function reindexQueue() {
    queue.forEach((entry, i) => { entry.position = i + 1; });
}

function handleClaim(event: ClaimEvent) {
    if (event.result !== "claimed") return;

    // Only the head account is ever loaded, so the label on the event is the
    // entry id. Matching on it rather than taking the first entry with claims
    // left keeps a claim from being credited to the wrong customer if the swap
    // and the redeem race.
    const entry = queue.find(e => e.id === event.redeemerLabel) ?? head();
    if (!entry || entry.claimsRemaining <= 0) return;

    entry.claimsRemaining--;
    entry.claimsReceived++;

    claims.push({
        entryId: entry.id,
        code: event.code,
        giftName: event.giftName,
        at: Date.now(),
    });

    log.success("Server", `Claim for queue entry ${entry.id}: ${event.code} (${entry.claimsRemaining} left)`);

    if (entry.callback) {
        void postCallback(entry, event.code, event.giftName);
    }

    if (entry.claimsRemaining <= 0) {
        queue = queue.filter(e => e.id !== entry.id);
        reindexQueue();
        log.info("Server", `Entry ${entry.id} fulfilled, removed from queue`);
    }

    syncRedeemer();
}

function handleRequest(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const method = req.method ?? "GET";
    const path = url.pathname;

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

    if (method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
    }

    if (!auth(req)) return json(res, 401, { error: "Unauthorized" });

    if (method === "GET" && path === "/health") {
        return json(res, 200, {
            running: engine?.isRunning() ?? false,
            queue: queue.length,
            stats: engine?.getStats() ?? null,
        });
    }

    if (method === "GET" && path === "/queue") {
        return json(res, 200, {
            entries: queue.map(e => ({
                id: e.id,
                position: e.position,
                claimsRemaining: e.claimsRemaining,
                claimsReceived: e.claimsReceived,
                joinedAt: e.joinedAt,
            })),
        });
    }

    if (method === "POST" && path === "/queue") {
        // The store owns the queue when sync is on, and the next pull would
        // drop anything added here.
        if (sync) return json(res, 409, { error: "Queue is managed by the store; add the entry there" });

        void (async () => {
            try {
                const body = JSON.parse(await readBody(req));
                const token = String(body.token ?? "").trim();
                const wanted = Math.max(1, Math.min(100, Math.floor(Number(body.claims) || 1)));
                const proxy = String(body.proxy ?? "").trim();
                const callback = typeof body.callback === "string" ? body.callback.trim() : undefined;
                const callbackSecret = typeof body.callbackSecret === "string" ? body.callbackSecret.trim() : undefined;

                if (!token) return json(res, 400, { error: "token is required" });

                const entry: QueueEntry = {
                    id: randomUUID(),
                    token,
                    proxy,
                    claimsRemaining: wanted,
                    claimsReceived: 0,
                    position: queue.length + 1,
                    joinedAt: Date.now(),
                    callback,
                    callbackSecret,
                };

                queue.push(entry);
                syncRedeemer();

                log.info("Server", `New queue entry ${entry.id}: ${wanted} claim(s), position ${entry.position}`);

                return json(res, 201, {
                    id: entry.id,
                    position: entry.position,
                    claimsRemaining: entry.claimsRemaining,
                });
            } catch (err) {
                return json(res, 400, { error: "Invalid request body" });
            }
        })();
        return;
    }

    if (method === "GET" && path.startsWith("/queue/")) {
        const id = path.slice("/queue/".length);
        const entry = queue.find(e => e.id === id);

        if (!entry) return json(res, 404, { error: "Entry not found" });

        const entryClaims = claims.filter(c => c.entryId === id);
        return json(res, 200, {
            id: entry.id,
            position: entry.position,
            claimsRemaining: entry.claimsRemaining,
            claimsReceived: entry.claimsReceived,
            joinedAt: entry.joinedAt,
            claims: entryClaims,
        });
    }

    if (method === "DELETE" && path.startsWith("/queue/")) {
        const id = path.slice("/queue/".length);
        const before = queue.length;
        queue = queue.filter(e => e.id !== id);

        if (queue.length === before) return json(res, 404, { error: "Entry not found" });

        reindexQueue();
        syncRedeemer();
        log.info("Server", `Removed queue entry ${id}`);
        return json(res, 200, { ok: true });
    }

    if (method === "POST" && path === "/start") {
        if (engine?.isRunning()) return json(res, 409, { error: "Already running" });

        const errors = validateForStart(config, { redeemersFromQueue: true });
        if (errors.length > 0) return json(res, 400, { errors });

        redeemerId = null;
        engine = new GiftEngine(config);
        engine.on("claim", handleClaim);
        engine.start();
        syncRedeemer();

        return json(res, 200, { ok: true });
    }

    if (method === "POST" && path === "/stop") {
        if (engine) {
            engine.stop();
            engine.removeAllListeners();
            engine = null;
        }
        return json(res, 200, { ok: true });
    }

    if (method === "GET" && path === "/claims") {
        return json(res, 200, { claims });
    }

    json(res, 404, { error: "Not found" });
}

export interface ServerOptions {
    config: NitorConfig;
    port: number;
    host: string;
    token: string;
    dataDir: string;
    /** Store API root plus its key; omit to run the queue purely over this API. */
    sync?: QueueSync;
    syncIntervalMs?: number;
}

export async function startServer(options: ServerOptions) {
    config = options.config;
    apiToken = options.token;
    sync = options.sync ?? null;

    initJoinedStore(options.dataDir);

    log.info("Server", "Refreshing client fingerprint...");
    const { buildNumber } = await refreshFingerprint();
    if (buildNumber) {
        config.clientBuildNumber = buildNumber;
        log.info("Server", `Build number: ${buildNumber}`);
    }

    const server = createServer(handleRequest);

    server.listen(options.port, options.host, () => {
        log.info("Server", `API listening on ${options.host}:${options.port}`);
    });

    // The queue is empty on boot, so the detectors come up now and the first
    // customer to join supplies the redeemer.
    config.redeemers = [];
    const errors = validateForStart(config, { redeemersFromQueue: true });
    if (errors.length === 0) {
        engine = new GiftEngine(config);
        engine.on("claim", handleClaim);
        engine.start();
        log.info("Server", "Engine started, waiting for queue");
    } else {
        log.warn("Server", `Not auto-starting engine: ${errors[0]}`);
    }

    if (sync) {
        const every = Math.max(5000, options.syncIntervalMs ?? 15_000);
        log.info("Server", `Syncing queue from ${sync.base} every ${every / 1000}s`);

        await pullQueue();
        syncTimer = setInterval(() => void pullQueue(), every);
        syncTimer.unref?.();
    }

    return server;
}

export function stopServer() {
    if (syncTimer !== null) {
        clearInterval(syncTimer);
        syncTimer = null;
    }
    engine?.stop();
}
