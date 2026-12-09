import { EventEmitter } from "events";

import { readChallenge, solveCaptcha, type BrowserSolver } from "./captcha.js";
import type { CaptchaConfig, JoinConfig } from "./config.js";
import { DISCORD_API, fetchSelf } from "./discord.js";
import { DiscordGateway } from "./gateway.js";
import * as log from "./logger.js";
import type { AccountSession } from "./session.js";

/** Discord's own discovery page sends this, and a join without it looks automated. */
const DISCOVERY_CONTEXT = Buffer.from(
    JSON.stringify({ location: "Guild Discovery" }),
).toString("base64");

const READY_TIMEOUT_MS = 20_000;
const PAGE_SIZE = 48;

export type JoinOutcome = "joined" | "failed" | "skipped" | "would-join";

export interface JoinEvent {
    id: number;
    at: number;
    accountLabel: string;
    guildId: string;
    guildName: string;
    memberCount: number;
    outcome: JoinOutcome;
    /** One readable line per gate that was cleared, in the order they were cleared. */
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

interface DiscoveryGuild {
    id: string;
    name: string;
    approximate_member_count: number;
}

export interface JoinerHooks {
    getJoined(userId: string): Set<string>;
    addJoined(userId: string, guildId: string): void;
}

interface GuildChannel {
    id: string;
    name: string;
    type: number;
}

interface ScreeningField {
    field_type: string;
    label: string;
    required: boolean;
    values?: string[];
    response?: unknown;
}

interface ScreeningForm {
    version: string;
    form_fields: ScreeningField[];
}

interface OnboardingPrompt {
    id: string;
    title: string;
    options: { id: string; }[];
    single_select: boolean;
    required: boolean;
    in_onboarding: boolean;
}

interface OnboardingForm {
    enabled: boolean;
    prompts: OnboardingPrompt[];
}

interface ButtonComponent {
    type: number;
    label?: string;
    custom_id?: string;
    url?: string;
    components?: ButtonComponent[];
}

/**
 * permanent marks a failure where retrying the same guild is pointless.
 * blocked marks Discord's anti-abuse block, which is about the account rather
 * than the guild, so every later join on that account would be refused too.
 */
type JoinAttempt =
    | { ok: true; }
    | { ok: false; error: string; permanent: boolean; blocked: boolean; };

function sleep(ms: number) {
    return new Promise<void>(resolve => setTimeout(resolve, ms));
}

/** Discord's error bodies are far more useful than the status alone. */
async function describeFailure(response: Response): Promise<string> {
    let detail = "";
    try {
        detail = (await response.text()).slice(0, 300);
    } catch {
        // Body already consumed or the connection dropped.
    }
    return detail ? `HTTP ${response.status}: ${detail}` : `HTTP ${response.status}`;
}

/**
 * Emits:
 * - `progress` (JoinProgress) as counters move
 * - `join` (JoinEvent) once per guild considered
 * - `done` (JoinProgress) when the run ends for any reason
 */
export class GuildJoiner extends EventEmitter {
    private sessions: AccountSession[];
    private settings: JoinConfig;
    private captcha: CaptchaConfig;
    private presence: string;
    private hooks: JoinerHooks;
    private browserSolver?: BrowserSolver;

    private running = false;
    private aborted = false;
    private dryRun = false;
    private nextEventId = 1;

    private accountLabel: string | null = null;
    private accountsDone = 0;
    private counts = { joined: 0, skipped: 0, failed: 0 };
    private startedAt: number | null = null;

    constructor(
        sessions: AccountSession[],
        settings: JoinConfig,
        captcha: CaptchaConfig,
        presence: string,
        hooks: JoinerHooks,
        browserSolver?: BrowserSolver,
    ) {
        super();
        this.sessions = sessions;
        this.settings = settings;
        this.captcha = captcha;
        this.presence = presence;
        this.hooks = hooks;
        this.browserSolver = browserSolver;
    }

    isRunning() {
        return this.running;
    }

    getProgress(): JoinProgress {
        return {
            running: this.running,
            dryRun: this.dryRun,
            accountLabel: this.accountLabel,
            accountsDone: this.accountsDone,
            accountsTotal: this.sessions.length,
            joined: this.counts.joined,
            skipped: this.counts.skipped,
            failed: this.counts.failed,
            startedAt: this.startedAt,
        };
    }

    stop() {
        if (!this.running) return;
        this.aborted = true;
        log.info("Joiner", "Stopping after the current server");
    }

    async run(dryRun: boolean) {
        if (this.running) return;

        this.running = true;
        this.aborted = false;
        this.dryRun = dryRun;
        this.accountsDone = 0;
        this.counts = { joined: 0, skipped: 0, failed: 0 };
        this.startedAt = Date.now();

        log.info("Joiner", dryRun
            ? `Dry run over ${this.sessions.length} detector(s). Nothing will be joined.`
            : `Joining up to ${this.settings.maxPerAccount} server(s) on each of ${this.sessions.length} detector(s).`);

        this.emitProgress();

        for (const session of this.sessions) {
            if (this.aborted) break;

            this.accountLabel = session.label;
            this.emitProgress();

            try {
                await this.runAccount(session);
            } catch (err) {
                log.error("Joiner", `${session.label}: ${err instanceof Error ? err.message : String(err)}`);
            }

            this.accountsDone++;
            this.emitProgress();
        }

        this.running = false;
        this.accountLabel = null;

        log.info("Joiner", `Finished. ${this.counts.joined} joined, ${this.counts.skipped} skipped, ${this.counts.failed} failed.`);

        const final = this.getProgress();
        this.emit("progress", final);
        this.emit("done", final);
    }

    private emitProgress() {
        this.emit("progress", this.getProgress());
    }

    private publish(event: Omit<JoinEvent, "id" | "at">) {
        this.emit("join", { ...event, id: this.nextEventId++, at: Date.now() });
    }

    /**
     * A dry run still connects, because the account identity decides which
     * join history applies and an unreachable token should fail the same way.
     */
    private async runAccount(session: AccountSession) {
        // Cookies first, the way a browser reaches discord.com before it opens
        // a socket, and over this account's own proxy so the jar and the
        // traffic that replays it come from one address.
        await session.primeCookies();
        await this.reportAccountState(session);

        const opened = await this.openSession(session);
        if (!opened) return;

        const { gateway, userId } = opened;

        try {
            const already = this.hooks.getJoined(userId);
            const target = this.settings.maxPerAccount;

            let taken = 0;
            let offset = 0;
            let blocked = false;

            while (taken < target && !this.aborted && !blocked) {
                const guilds = await this.fetchDiscovery(session, offset);
                if (guilds.length === 0) break;

                for (const guild of guilds) {
                    if (this.aborted || taken >= target) break;

                    if (already.has(guild.id)) continue;
                    if (guild.approximate_member_count < this.settings.minMemberCount) continue;

                    taken++;

                    if (this.dryRun) {
                        this.counts.skipped++;
                        this.publish({
                            accountLabel: session.label,
                            guildId: guild.id,
                            guildName: guild.name,
                            memberCount: guild.approximate_member_count,
                            outcome: "would-join",
                            gates: [],
                        });
                        this.emitProgress();
                        continue;
                    }

                    blocked = await this.joinOne(session, guild, gateway.getSessionId(), userId, already);
                    this.emitProgress();

                    // More joins from a blocked account only deepen the flag.
                    if (blocked) break;

                    if (!this.aborted) await sleep(this.settings.joinDelayMs);
                }

                offset += PAGE_SIZE;
                if (guilds.length < PAGE_SIZE) break;
            }
        } finally {
            gateway.destroy();
        }
    }

    /**
     * An account missing email or phone verification is refused for reasons
     * that have nothing to do with the proxy or the captcha, so it is worth
     * naming before a run spends solves finding out.
     */
    private async reportAccountState(session: AccountSession) {
        const self = await fetchSelf(session);
        if (!self.ok) {
            log.warn("Joiner", `${session.label} could not be identified over ${session.describeRoute()}: ${self.error}`);
            return;
        }

        const missing: string[] = [];
        if (!self.user.emailVerified) missing.push("email not verified");
        if (!self.user.hasPhone) missing.push("no phone attached");

        if (missing.length === 0) {
            log.info("Joiner", `${session.label} is @${self.user.username}, verified, via ${session.describeRoute()}`);
            return;
        }

        log.warn("Joiner", `${session.label} is @${self.user.username} with ${missing.join(" and ")}. Discord restricts what such accounts may do, which surfaces as a 403 on join.`);
    }

    private async joinOne(
        session: AccountSession,
        guild: DiscoveryGuild,
        sessionId: string | null,
        userId: string,
        already: Set<string>,
    ): Promise<boolean> {
        const base = {
            accountLabel: session.label,
            guildId: guild.id,
            guildName: guild.name,
            memberCount: guild.approximate_member_count,
        };

        const joined = await this.attemptJoin(session, guild);
        if (!joined.ok) {
            if (joined.blocked) {
                this.counts.failed++;
                log.error("Joiner", `${session.label} was refused at the account level on ${guild.name}, skipping the rest of this account. Discord said: ${joined.error}`);
                this.publish({ ...base, outcome: "failed", gates: [], error: joined.error });
                return true;
            }

            // A transient failure (captcha with no key, a solver outage, a
            // network blip) leaves the guild out of the history, so warming the
            // account or adding a key and rerunning will try it again. Only a
            // hard rejection is remembered.
            if (joined.permanent) {
                already.add(guild.id);
                this.hooks.addJoined(userId, guild.id);
            }

            this.counts.failed++;
            log.error("Joiner", `${session.label} could not join ${guild.name}: ${joined.error}`);
            this.publish({ ...base, outcome: "failed", gates: [], error: joined.error });
            return false;
        }

        already.add(guild.id);
        this.hooks.addJoined(userId, guild.id);

        this.counts.joined++;
        log.success("Joiner", `${session.label} joined ${guild.name} (${guild.approximate_member_count} members)`);

        if (!this.settings.autoVerify) {
            this.publish({ ...base, outcome: "joined", gates: [] });
            return false;
        }

        const gates = await this.clearGates(session, guild.id, sessionId);
        this.publish({ ...base, outcome: "joined", gates: gates.cleared, error: gates.error });
        return false;
    }

    /**
     * One PUT to join, with the captcha dance folded in: a flagged account gets
     * a 400 carrying an hCaptcha challenge, which the configured solver turns
     * into a token so the join can be resent. The resend can itself be
     * challenged, so it loops until maxAttempts solves have been submitted.
     */
    private async attemptJoin(
        session: AccountSession,
        guild: DiscoveryGuild,
    ): Promise<JoinAttempt> {
        const extra: Record<string, string> = { "X-Context-Properties": DISCOVERY_CONTEXT };

        // maxAttempts counts solves, not requests, so the loop runs one extra
        // pass. Without it the last captcha is solved, paid for and then thrown
        // away when the budget runs out instead of ever being submitted.
        let solves = 0;

        for (let attempt = 0; attempt <= this.captcha.maxAttempts; attempt++) {
            let response: Response;
            try {
                response = await session.fetch(`${DISCORD_API}/guilds/${guild.id}/members/@me`, {
                    method: "PUT",
                    headers: extra,
                    body: "{}",
                    signal: AbortSignal.timeout(15_000),
                });
            } catch (err) {
                // A network error or timeout says nothing about the guild, so a
                // later run should try it again.
                return {
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                    permanent: false,
                    blocked: false,
                };
            }

            if (response.ok) return { ok: true };

            // The body is read once here, so describeFailure cannot be reused.
            const raw = await response.text().catch(() => "");
            let parsed: unknown = null;
            try {
                parsed = JSON.parse(raw);
            } catch {
                // Not JSON, so it cannot be a captcha challenge.
            }

            const challenge = response.status === 400 ? readChallenge(parsed) : null;
            if (!challenge) {
                // Whether a refusal arrived before or after a solved captcha is
                // the first thing worth knowing, and the status alone hides it.
                const submitted = solves > 0 ? ` (after submitting ${solves} solved captcha(s))` : "";
                const detail = raw
                    ? `HTTP ${response.status}${submitted}: ${raw.slice(0, 300)}`
                    : `HTTP ${response.status}${submitted}`;

                // 403 with code 10008 reads "Unknown Message" but means the
                // request was refused by Discord's anti-abuse system. The guild
                // never rejected anything, so it must stay retryable.
                const code = typeof parsed === "object" && parsed !== null
                    ? (parsed as { code?: unknown; }).code
                    : undefined;
                const blocked = response.status === 403 && code === 10008;

                // 429 and 5xx are the server's problem, not the guild's; only a
                // real 4xx rejection (banned, gone, forbidden) is worth burning
                // the dedup slot so the same dead target is not retried forever.
                const permanent = !blocked && response.status !== 429 && response.status < 500;
                return { ok: false, error: detail, permanent, blocked };
            }

            // A token was already sent and Discord asked for a captcha anyway, so
            // the solve was refused rather than skipped. The body is the only
            // clue about why, and nothing else records it.
            if (solves > 0) {
                log.warn("Joiner", `${session.label}: ${guild.name} rejected a solved token, Discord said ${raw.slice(0, 200) || "(empty body)"}`);
            }

            if (solves >= this.captcha.maxAttempts) break;

            // Stopping should not pay for one more solve that nothing will use.
            if (this.aborted) {
                return {
                    ok: false,
                    error: "Run stopped before the captcha was solved",
                    permanent: false,
                    blocked: false,
                };
            }

            if (this.captcha.provider !== "auto" && this.captcha.provider !== "nitor" && this.captcha.provider !== "harvester" && !this.captcha.apiKey) {
                return {
                    ok: false,
                    error: "Captcha required but no solver API key is set",
                    permanent: false,
                    blocked: false,
                };
            }

            if (this.captcha.provider === "harvester" && !this.captcha.harvesterUrl) {
                return {
                    ok: false,
                    error: "Captcha required but no harvester URL is set",
                    permanent: false,
                    blocked: false,
                };
            }

            solves++;
            log.info("Joiner", `${session.label} hit a captcha on ${guild.name}, solving (${solves}/${this.captcha.maxAttempts})`);

            const solved = await solveCaptcha(
                this.captcha.provider,
                this.captcha.apiKey,
                challenge,
                () => this.aborted,
                this.browserSolver,
                session,
                this.captcha.harvesterUrl,
            );
            if (!solved.ok) return { ok: false, error: solved.error, permanent: false, blocked: false };

            extra["X-Captcha-Key"] = solved.token;
            // Each challenge carries its own rqtoken, so a previous one left in
            // place is sent against the wrong challenge and rejected.
            if (solved.rqtoken) extra["X-Captcha-Rqtoken"] = solved.rqtoken;
            else delete extra["X-Captcha-Rqtoken"];
        }

        return {
            ok: false,
            error: `Discord rejected ${this.captcha.maxAttempts} solved captcha(s) for this server`,
            permanent: false,
            blocked: false,
        };
    }

    /**
     * Three different things can hide every channel behind a gate, and a server
     * may use any combination, so all three are attempted in the order Discord
     * itself presents them.
     */
    private async clearGates(
        session: AccountSession,
        guildId: string,
        sessionId: string | null,
    ): Promise<{ cleared: string[]; error?: string; }> {
        const cleared: string[] = [];
        const problems: string[] = [];

        // The join itself already landed, so stopping here only leaves the
        // account inside the server ungated, which a later run can finish.
        if (this.aborted) return { cleared, error: "Run stopped before verification" };

        await sleep(this.settings.verifyDelayMs);
        if (this.aborted) return { cleared, error: "Run stopped before verification" };

        const rules = await this.acceptRules(session, guildId);
        if (rules.done) cleared.push("rules accepted");
        else if (rules.error) problems.push(`rules: ${rules.error}`);

        if (!this.aborted) {
            const onboarding = await this.answerOnboarding(session, guildId);
            if (onboarding.done) cleared.push(onboarding.summary);
            else if (onboarding.error) problems.push(`onboarding: ${onboarding.error}`);
        }

        if (!this.aborted) {
            const button = await this.clickVerifyButton(session, guildId, sessionId);
            if (button.done) cleared.push(button.summary);
            else if (button.error) problems.push(`button: ${button.error}`);
        }

        if (cleared.length > 0) {
            log.success("Joiner", `${session.label} cleared ${cleared.join(", ")}`);
        }

        return { cleared, error: problems.length > 0 ? problems.join(" | ") : undefined };
    }

    /** The "Agree & Continue" rules modal, which Discord calls membership screening. */
    private async acceptRules(
        session: AccountSession,
        guildId: string,
    ): Promise<{ done: boolean; error?: string; }> {
        let form: ScreeningForm;

        try {
            const response = await session.fetch(
                `${DISCORD_API}/guilds/${guildId}/member-verification?with_guild=false`,
                { signal: AbortSignal.timeout(15_000) },
            );

            // 404 is the normal answer for a server with no rules gate.
            if (response.status === 404) return { done: false };
            if (!response.ok) return { done: false, error: await describeFailure(response) };

            form = (await response.json()) as ScreeningForm;
        } catch (err) {
            return { done: false, error: err instanceof Error ? err.message : String(err) };
        }

        if (!form?.version || !Array.isArray(form.form_fields)) return { done: false };

        try {
            const response = await session.fetch(`${DISCORD_API}/guilds/${guildId}/requests/@me`, {
                method: "PUT",
                body: JSON.stringify({
                    version: form.version,
                    form_fields: form.form_fields.map(field => ({ ...field, response: true })),
                }),
                signal: AbortSignal.timeout(15_000),
            });

            if (!response.ok) return { done: false, error: await describeFailure(response) };
            return { done: true };
        } catch (err) {
            return { done: false, error: err instanceof Error ? err.message : String(err) };
        }
    }

    /**
     * The "Question 1 of 4" prompts. Options carry the channels and roles they
     * unlock, so picking everything a prompt allows is what makes the most
     * channels visible, which is the whole reason a detector joins at all.
     */
    private async answerOnboarding(
        session: AccountSession,
        guildId: string,
    ): Promise<{ done: boolean; summary: string; error?: string; }> {
        let form: OnboardingForm;

        try {
            const response = await session.fetch(`${DISCORD_API}/guilds/${guildId}/onboarding`, {
                signal: AbortSignal.timeout(15_000),
            });

            if (response.status === 404) return { done: false, summary: "" };
            if (!response.ok) return { done: false, summary: "", error: await describeFailure(response) };

            form = (await response.json()) as OnboardingForm;
        } catch (err) {
            return { done: false, summary: "", error: err instanceof Error ? err.message : String(err) };
        }

        if (!form?.enabled || !Array.isArray(form.prompts)) return { done: false, summary: "" };

        const prompts = form.prompts.filter(prompt => prompt.in_onboarding && prompt.options?.length > 0);
        if (prompts.length === 0) return { done: false, summary: "" };

        const now = Date.now();
        const responses: string[] = [];
        const promptsSeen: Record<string, number> = {};
        const responsesSeen: Record<string, number> = {};

        for (const prompt of prompts) {
            promptsSeen[prompt.id] = now;

            const picked = this.settings.onboardingPickAll && !prompt.single_select
                ? prompt.options
                : prompt.options.slice(0, 1);

            for (const option of picked) {
                responses.push(option.id);
                responsesSeen[option.id] = now;
            }
        }

        try {
            const response = await session.fetch(`${DISCORD_API}/guilds/${guildId}/onboarding-responses`, {
                method: "POST",
                body: JSON.stringify({
                    onboarding_responses: responses,
                    onboarding_prompts_seen: promptsSeen,
                    onboarding_responses_seen: responsesSeen,
                }),
                signal: AbortSignal.timeout(15_000),
            });

            if (!response.ok) {
                return { done: false, summary: "", error: await describeFailure(response) };
            }

            return {
                done: true,
                summary: `onboarding answered (${prompts.length} question${prompts.length === 1 ? "" : "s"}, ${responses.length} picked)`,
            };
        } catch (err) {
            return { done: false, summary: "", error: err instanceof Error ? err.message : String(err) };
        }
    }

    /**
     * Finds the first button in a rules-style channel whose label reads like a
     * verification prompt and clicks it as that account.
     */
    private async clickVerifyButton(
        session: AccountSession,
        guildId: string,
        sessionId: string | null,
    ): Promise<{ done: boolean; summary: string; error?: string; }> {
        if (!sessionId) {
            return { done: false, summary: "", error: "No gateway session for the interaction" };
        }

        let channels: GuildChannel[];
        try {
            const response = await session.fetch(`${DISCORD_API}/guilds/${guildId}/channels`, {
                signal: AbortSignal.timeout(15_000),
            });
            if (!response.ok) {
                return { done: false, summary: "", error: await describeFailure(response) };
            }
            channels = (await response.json()) as GuildChannel[];
        } catch (err) {
            return { done: false, summary: "", error: err instanceof Error ? err.message : String(err) };
        }

        const candidates = channels.filter(channel =>
            channel.type === 0
            && this.settings.verifyKeywords.some(word => channel.name?.toLowerCase().includes(word)));

        for (const channel of candidates) {
            if (this.aborted) break;

            try {
                const response = await session.fetch(
                    `${DISCORD_API}/channels/${channel.id}/messages?limit=10`,
                    { signal: AbortSignal.timeout(15_000) },
                );
                if (!response.ok) continue;

                const messages = (await response.json()) as any[];
                if (!Array.isArray(messages)) continue;

                for (const message of messages) {
                    const button = this.findButton(message.components ?? []);
                    if (!button?.custom_id) continue;

                    const clicked = await this.click(session, message, channel.id, guildId, button.custom_id, sessionId);

                    if (clicked.ok) {
                        return { done: true, summary: `clicked "${button.label}" in #${channel.name}` };
                    }

                    return { done: false, summary: "", error: clicked.error };
                }
            } catch {
                // Unreadable channel, which is normal before a gate is cleared. Try the next.
            }
        }

        // No button at all is the common case, so it is not reported as a problem.
        return { done: false, summary: "" };
    }

    private findButton(components: ButtonComponent[]): ButtonComponent | null {
        for (const row of components) {
            for (const component of row.components ?? []) {
                if (component.type !== 2 || !component.custom_id || !component.label || component.url) continue;

                const label = component.label.toLowerCase();
                if (this.settings.verifyKeywords.some(word => label.includes(word))) return component;
            }
        }
        return null;
    }

    private async click(
        session: AccountSession,
        message: any,
        channelId: string,
        guildId: string,
        customId: string,
        sessionId: string,
    ): Promise<{ ok: true; } | { ok: false; error: string; }> {
        try {
            const response = await session.fetch(`${DISCORD_API}/interactions`, {
                method: "POST",
                body: JSON.stringify({
                    type: 3,
                    nonce: String(BigInt(Date.now() - 1420070400000) << 22n),
                    guild_id: guildId,
                    channel_id: channelId,
                    message_id: message.id,
                    message_flags: message.flags ?? 0,
                    application_id: message.application_id ?? message.author?.id,
                    session_id: sessionId,
                    data: { component_type: 2, custom_id: customId },
                }),
                signal: AbortSignal.timeout(15_000),
            });

            if (!response.ok) return { ok: false, error: await describeFailure(response) };
            return { ok: true };
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    }

    private async fetchDiscovery(session: AccountSession, offset: number): Promise<DiscoveryGuild[]> {
        const url = `${DISCORD_API}/discoverable-guilds?offset=${offset}&limit=${PAGE_SIZE}`;
        const response = await session.fetch(url, { signal: AbortSignal.timeout(15_000) });

        if (!response.ok) throw new Error(`Discovery failed, ${await describeFailure(response)}`);

        const body = (await response.json()) as { guilds?: DiscoveryGuild[]; };
        return Array.isArray(body.guilds) ? body.guilds : [];
    }

    /** Resolves once the account's gateway is READY, since the session id comes from it. */
    private openSession(session: AccountSession) {
        return new Promise<{ gateway: DiscordGateway; userId: string; } | null>(resolve => {
            let settled = false;

            const gateway = new DiscordGateway(
                session,
                this.presence,
                {
                    onDispatch: () => {},
                    onReady: userId => {
                        if (settled) return;
                        settled = true;
                        clearTimeout(timer);
                        resolve({ gateway, userId });
                    },
                    onState: (state, detail) => {
                        if (settled || state !== "closed") return;
                        settled = true;
                        clearTimeout(timer);
                        log.error("Joiner", `${session.label} could not connect: ${detail ?? "closed"}`);
                        gateway.destroy();
                        resolve(null);
                    },
                    onClose: () => {},
                },
            );

            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                log.error("Joiner", `${session.label} did not become ready in time`);
                gateway.destroy();
                resolve(null);
            }, READY_TIMEOUT_MS);

            gateway.connect();
        });
    }
}
