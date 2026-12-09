import { EventEmitter } from "events";

import type { BrowserSolver } from "./captcha.js";
import type { NitorConfig } from "./config.js";
import { DiscordGateway, type GatewayState } from "./gateway.js";
import * as log from "./logger.js";
import { RedeemerPool } from "./redeemer.js";
import { resolveGift, type GiftResolution } from "./resolver.js";
import { createSessions, type AccountSession } from "./session.js";
import { sendCodeForwardWebhook, sendClaimWebhook } from "./webhook.js";

const GIFT_REGEX =
    /(?:discord\.gift\/|discord(?:app)?\.com\/gifts?\/)([a-zA-Z0-9]{16,24})/g;
const SEEN_LIMIT = 500;

interface ClaimRequest {
    code: string;
    detectorLabel: string;
    authorId: string;
    authorName: string;
    channelId: string;
    guildId?: string;
    detectedAt: number;
}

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

/**
 * Emits:
 * - `stats` (EngineStats) whenever a counter or the queue depth moves
 * - `detectors` (DetectorStatus[]) on any gateway state change
 * - `claim` (ClaimEvent) once per settled code
 */
export class GiftEngine extends EventEmitter {
    private config: NitorConfig;
    private pool: RedeemerPool;
    private detectorSessions: AccountSession[];
    private redeemerSessions: AccountSession[];
    private gateways: DiscordGateway[] = [];
    private seenCodes = new Set<string>();
    private detectorUserIds = new Set<string>();
    private queue: ClaimRequest[] = [];
    private processing = false;
    private queueTimer: ReturnType<typeof setTimeout> | null = null;
    private lastRedeemAt = 0;
    private running = false;
    private nextEventId = 1;

    private detectorStatus = new Map<string, DetectorStatus>();
    private stats = { detected: 0, claimed: 0, failed: 0, skipped: 0 };
    private startedAt: number | null = null;

    private browserSolver?: BrowserSolver;

    constructor(config: NitorConfig, browserSolver?: BrowserSolver) {
        super();
        this.config = config;
        this.browserSolver = browserSolver;

        const detectors = createSessions(config.detectors, config.clientBuildNumber);
        const redeemers = createSessions(config.redeemers, config.clientBuildNumber);

        // validateForStart already refuses a run with an unusable proxy, so
        // anything reported here is a backstop rather than the normal path.
        for (const problem of [...detectors.errors, ...redeemers.errors]) {
            log.error("Nitor", problem);
        }

        this.detectorSessions = detectors.sessions;
        this.redeemerSessions = redeemers.sessions;
        this.pool = new RedeemerPool(
            this.redeemerSessions,
            config.captcha,
            this.browserSolver,
            () => !this.running,
        );
    }

    /** Gift lookups need an authenticated user; the first redeemer stands in. */
    private resolve(code: string): Promise<GiftResolution> {
        const session = this.redeemerSessions[0];
        if (!session) return Promise.resolve({ status: "error", exhausted: false, name: null });

        return resolveGift(code, session);
    }

    isRunning() {
        return this.running;
    }

    getStats(): EngineStats {
        return { ...this.stats, queued: this.queue.length, startedAt: this.startedAt };
    }

    getDetectors(): DetectorStatus[] {
        return this.config.detectors.map(
            detector => this.detectorStatus.get(detector.id) ?? {
                id: detector.id,
                label: detector.label,
                state: "idle" as GatewayState,
            },
        );
    }

    /**
     * Swaps the redeemer accounts on a live run. Only the redeemer sessions are
     * rebuilt: redeemers never hold a socket, so the detector gateways stay up
     * and no reconnect is spent. Used by the queue service, which keeps exactly
     * one redeemer loaded — the account at the head of the queue.
     */
    setRedeemers(configs: NitorConfig["redeemers"]) {
        const old = this.redeemerSessions;
        const built = createSessions(configs, this.config.clientBuildNumber);
        for (const problem of built.errors) log.error("Nitor", problem);

        this.config.redeemers = configs;
        this.redeemerSessions = built.sessions;
        this.pool = new RedeemerPool(
            built.sessions,
            this.config.captcha,
            this.browserSolver,
            () => !this.running,
        );

        for (const session of old) void session.destroy();
        if (this.running) {
            for (const session of built.sessions) void session.primeCookies();
        }

        log.info("Nitor", `Redeemers swapped: ${built.sessions.length} loaded`);
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.startedAt = Date.now();

        log.info("Nitor", `${this.config.detectors.length} detector(s), ${this.config.redeemers.length} redeemer(s)`);
        log.info("Nitor", `Presence: ${this.config.presence} | Verify: ${this.config.verifyBeforeRedeem} | Delay: ${this.config.redeemDelayMs}ms`);

        if (this.config.webhook) {
            log.info("Nitor", "Webhook configured");
        }

        const filterSummary: string[] = [];
        const f = this.config.filters;
        if (f.allowedGuildIds.length) filterSummary.push(`allow guilds: ${f.allowedGuildIds.length}`);
        if (f.blockedGuildIds.length) filterSummary.push(`block guilds: ${f.blockedGuildIds.length}`);
        if (f.allowedChannelIds.length) filterSummary.push(`allow channels: ${f.allowedChannelIds.length}`);
        if (f.blockedChannelIds.length) filterSummary.push(`block channels: ${f.blockedChannelIds.length}`);
        if (f.allowedUserIds.length) filterSummary.push(`allow users: ${f.allowedUserIds.length}`);
        if (f.blockedUserIds.length) filterSummary.push(`block users: ${f.blockedUserIds.length}`);
        if (filterSummary.length) {
            log.info("Nitor", `Filters: ${filterSummary.join(", ")}`);
        }

        for (const session of this.detectorSessions) {
            this.detectorStatus.set(session.id, {
                id: session.id,
                label: session.label,
                state: "idle",
            });

            const gw = new DiscordGateway(
                session,
                this.config.presence,
                {
                    onDispatch: (event, data) => this.onDispatch(event, data, session.label),
                    onReady: (userId, username, guildCount) => {
                        this.detectorUserIds.add(userId);
                        this.patchDetector(session.id, { username, guildCount });
                    },
                    onState: (state, detail) => {
                        this.patchDetector(session.id, { state, detail });
                    },
                    onClose: () => {},
                },
            );
            this.gateways.push(gw);

            // Cookies before the socket, the way a browser reaches discord.com
            // before it opens one. Non-fatal, so the connect runs either way,
            // and a stop during the prime leaves the socket unopened.
            void session.primeCookies().finally(() => {
                if (this.running) gw.connect();
            });
        }

        // Redeemers never open a socket, but their REST calls want a jar too.
        for (const session of this.redeemerSessions) void session.primeCookies();

        this.emitStats();
        this.emitDetectors();
    }

    stop() {
        if (!this.running) return;
        this.running = false;

        log.info("Nitor", `Stats: ${this.stats.detected} detected, ${this.stats.claimed} claimed, ${this.stats.failed} failed, ${this.stats.skipped} skipped`);

        for (const gw of this.gateways) gw.destroy();
        this.gateways = [];

        // Releases each proxy's socket pool. A restart builds fresh sessions.
        for (const session of [...this.detectorSessions, ...this.redeemerSessions]) {
            void session.destroy();
        }

        if (this.queueTimer !== null) {
            clearTimeout(this.queueTimer);
            this.queueTimer = null;
        }

        this.queue.length = 0;
        this.detectorUserIds.clear();

        for (const [id, status] of this.detectorStatus) {
            this.detectorStatus.set(id, { ...status, state: "idle", detail: undefined });
        }

        this.startedAt = null;
        this.emitStats();
        this.emitDetectors();
    }

    private patchDetector(id: string, patch: Partial<DetectorStatus>) {
        const current = this.detectorStatus.get(id);
        if (!current) return;

        this.detectorStatus.set(id, { ...current, ...patch });
        this.emitDetectors();
    }

    private emitStats() {
        this.emit("stats", this.getStats());
    }

    private emitDetectors() {
        this.emit("detectors", this.getDetectors());
    }

    private publishClaim(event: Omit<ClaimEvent, "id" | "at">) {
        this.emit("claim", { ...event, id: this.nextEventId++, at: Date.now() });
    }

    private onDispatch(event: string, data: any, detectorLabel: string) {
        if (event !== "MESSAGE_CREATE") return;
        if (!data?.content) return;

        if (this.config.filters.ignoreDetectorMessages && this.detectorUserIds.has(data.author?.id)) {
            return;
        }

        const guildId: string | undefined = data.guild_id;
        if (!this.passesFilter(guildId, this.config.filters.allowedGuildIds, this.config.filters.blockedGuildIds)) return;
        if (!this.passesFilter(data.channel_id, this.config.filters.allowedChannelIds, this.config.filters.blockedChannelIds)) return;
        if (!this.passesFilter(data.author?.id, this.config.filters.allowedUserIds, this.config.filters.blockedUserIds)) return;

        const codes = this.extractCodes(data.content);
        if (codes.length === 0) return;

        const authorName = data.author?.global_name ?? data.author?.username ?? "Unknown";

        // A detector seeing a message posted by our own forward webhook would
        // forward it again. Skip relaying webhook messages to break that loop.
        const fromWebhook = typeof data.webhook_id === "string";

        for (const code of codes) {
            if (this.seenCodes.has(code)) continue;

            const forwardOnly = this.config.forwardOnly;
            const willForward = this.config.forwardWebhook.length > 0 && !fromWebhook;

            if (willForward) {
                // Marked before the post in forward-only mode, so two detectors
                // seeing the same message cannot forward the code twice.
                if (forwardOnly) this.markSeen(code);

                void sendCodeForwardWebhook(this.config.forwardWebhook, code).catch(err => {
                    log.error("Engine", `Forward webhook failed for ${code}: ${err instanceof Error ? err.message : String(err)}`);

                    // Nothing else claims the code in forward-only mode, so a
                    // failed post must not leave it remembered.
                    if (forwardOnly) this.seenCodes.delete(code);
                });
            }

            if (forwardOnly) {
                if (!willForward) continue;

                this.stats.detected++;
                log.claim(detectorLabel, `Gift forwarded: ${code} from ${authorName} in ${guildId ?? "DM"}`);
                this.emitStats();
                continue;
            }

            // Capacity is checked before the code is marked seen, so a dropped
            // code is not remembered and a later message can still claim it.
            if (this.queue.length >= this.config.maxQueueSize) {
                log.warn("Engine", `Queue full, dropped: ${code}`);
                continue;
            }

            this.markSeen(code);
            this.stats.detected++;

            log.claim(detectorLabel, `Gift detected: ${code} from ${authorName} in ${guildId ?? "DM"}`);

            this.queue.push({
                code,
                detectorLabel,
                authorId: data.author?.id ?? "",
                authorName,
                channelId: data.channel_id,
                guildId,
                detectedAt: Date.now(),
            });
            this.emitStats();
            this.processQueue();
        }
    }

    private passesFilter(id: string | undefined, allowed: string[], blocked: string[]): boolean {
        if (id && blocked.includes(id)) return false;
        if (allowed.length === 0) return true;
        return id !== undefined && allowed.includes(id);
    }

    private extractCodes(content: string): string[] {
        const codes: string[] = [];
        for (const match of content.matchAll(GIFT_REGEX)) {
            const code = match[1];
            if (code && !codes.includes(code)) codes.push(code);
        }
        return codes;
    }

    private markSeen(code: string) {
        this.seenCodes.add(code);
        while (this.seenCodes.size > SEEN_LIMIT) {
            const oldest = this.seenCodes.values().next();
            if (oldest.done) break;
            this.seenCodes.delete(oldest.value);
        }
    }

    private processQueue() {
        if (!this.running) return;
        if (this.processing || this.queueTimer !== null) return;
        if (this.queue.length === 0) return;

        const wait =
            this.lastRedeemAt === 0
                ? 0
                : Math.max(0, this.lastRedeemAt + this.config.redeemDelayMs - Date.now());

        if (wait > 0) {
            this.queueTimer = setTimeout(() => {
                this.queueTimer = null;
                this.processQueue();
            }, wait);
            return;
        }

        const request = this.queue.shift();
        if (!request) return;

        this.processing = true;
        this.emitStats();

        this.claim(request)
            .catch(err => {
                log.error("Engine", `Claim error: ${err instanceof Error ? err.message : String(err)}`);
            })
            .finally(() => {
                this.processing = false;
                this.emitStats();
                this.processQueue();
            });
    }

    private async claim(request: ClaimRequest) {
        let giftName: string | null = null;

        if (this.config.verifyBeforeRedeem) {
            const resolved = await this.resolve(request.code);
            giftName = resolved.name;

            if (resolved.status === "invalid" || (resolved.status === "ok" && resolved.exhausted)) {
                const reason = resolved.status === "invalid" ? "invalid code" : "already used";
                log.info("Engine", `Skipped ${request.code}: ${reason}`);
                this.stats.skipped++;

                const elapsed = Date.now() - request.detectedAt;
                this.publishClaim({
                    code: request.code,
                    result: "skipped",
                    detectorLabel: request.detectorLabel,
                    redeemerLabel: "-",
                    authorName: request.authorName,
                    giftName,
                    elapsedMs: elapsed,
                    error: reason,
                });

                if (this.config.webhook) {
                    void sendClaimWebhook(
                        this.config.webhook, "skipped", request.code,
                        "-", request.detectorLabel, request.authorName,
                        giftName, elapsed,
                    ).catch(() => {});
                }
                return;
            }

            // A failed lookup says nothing about the code, so it is still tried.
            // The code stays marked seen: dropping the mark here would let a
            // second detector enqueue the same code and redeem it twice.
            if (resolved.status === "error") {
                log.warn("Engine", `Could not verify ${request.code}, trying anyway`);
            }
        }

        this.lastRedeemAt = Date.now();
        const result = await this.pool.redeem(request.code, request.channelId);
        const elapsed = Date.now() - request.detectedAt;

        if (result.success) {
            this.stats.claimed++;
            log.success("Engine", `Claimed ${request.code} via ${result.redeemerLabel} (${elapsed}ms)`);
        } else {
            this.stats.failed++;
            log.error("Engine", `FAILED ${request.code} via ${result.redeemerLabel}: ${result.error} (${elapsed}ms)`);
        }

        if (!giftName && !this.config.verifyBeforeRedeem) {
            const resolved = await this.resolve(request.code);
            giftName = resolved.name;
        }

        this.publishClaim({
            code: request.code,
            result: result.success ? "claimed" : "failed",
            detectorLabel: request.detectorLabel,
            redeemerLabel: result.redeemerLabel,
            authorName: request.authorName,
            giftName,
            elapsedMs: elapsed,
            error: result.error,
        });

        if (this.config.webhook) {
            void sendClaimWebhook(
                this.config.webhook,
                result.success ? "claimed" : "failed",
                request.code,
                result.redeemerLabel,
                request.detectorLabel,
                request.authorName,
                giftName,
                elapsed,
                result.error,
            ).catch(() => {});
        }
    }
}
