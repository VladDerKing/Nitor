import { readChallenge, solveCaptcha, type BrowserSolver } from "./captcha.js";
import type { CaptchaConfig } from "./config.js";
import { DISCORD_API } from "./discord.js";
import * as log from "./logger.js";
import type { AccountSession } from "./session.js";

export interface RedeemResult {
    success: boolean;
    status: number;
    redeemerLabel: string;
    error?: string;
    rateLimited: boolean;
}

export class RedeemerPool {
    private sessions: AccountSession[];
    private captcha: CaptchaConfig;
    private browserSolver?: BrowserSolver;
    private isAborted: () => boolean;
    private index = 0;

    constructor(
        sessions: AccountSession[],
        captcha: CaptchaConfig,
        browserSolver?: BrowserSolver,
        /**
         * Lets a stopped run cut a captcha solve short. Without it, pressing
         * Stop still waits out the solver window's full timeout.
         */
        isAborted: () => boolean = () => false,
    ) {
        this.sessions = sessions;
        this.captcha = captcha;
        this.browserSolver = browserSolver;
        this.isAborted = isAborted;
    }

    /**
     * Takes the next redeemer in the rotation. Only a rate limit falls through
     * to another account: any other failure is about the code, so retrying it
     * on a second account would just burn that account's limit too.
     */
    async redeem(code: string, channelId?: string): Promise<RedeemResult> {
        let last: RedeemResult | null = null;

        // The queue service runs with no redeemer whenever the queue is empty.
        // Reporting that as a rate limit would send the caller into a retry it
        // can never win.
        if (this.sessions.length === 0) {
            return {
                success: false,
                status: 0,
                redeemerLabel: "none",
                error: "No redeemer loaded",
                rateLimited: false,
            };
        }

        for (let attempt = 0; attempt < this.sessions.length; attempt++) {
            const session = this.sessions[this.index];
            this.index = (this.index + 1) % this.sessions.length;

            const result = await this.tryRedeem(session, code, channelId);
            last = result;

            if (result.success || !result.rateLimited) return result;

            log.warn("Redeemer", `${session.label} rate limited, trying next...`);
        }

        return last ?? {
            success: false,
            status: 429,
            redeemerLabel: "all",
            error: "All redeemers rate limited",
            rateLimited: true,
        };
    }

    private async tryRedeem(
        session: AccountSession,
        code: string,
        channelId?: string,
    ): Promise<RedeemResult> {
        const extra: Record<string, string> = {};
        let solves = 0;

        while (true) {
            try {
                const response = await session.fetch(
                    `${DISCORD_API}/entitlements/gift-codes/${encodeURIComponent(code)}/redeem`,
                    {
                        method: "POST",
                        headers: extra,
                        body: JSON.stringify({
                            channel_id: channelId ?? null,
                            payment_source_id: null,
                        }),
                        signal: AbortSignal.timeout(15_000),
                    },
                );

                const text = await response.text();

                if (response.status >= 200 && response.status < 300) {
                    return {
                        success: true,
                        status: response.status,
                        redeemerLabel: session.label,
                        rateLimited: false,
                    };
                }

                let parsed: unknown = null;
                try {
                    parsed = JSON.parse(text);
                } catch {
                    // Non-JSON body, so not a captcha challenge.
                }

                const challenge = response.status === 400 ? readChallenge(parsed) : null;

                if (!challenge) {
                    let errorMsg = `HTTP ${response.status}`;
                    if (parsed && typeof parsed === "object") {
                        const body = parsed as { message?: unknown; captcha_key?: unknown; };
                        if (typeof body.message === "string") errorMsg = `${response.status}: ${body.message}`;
                        if (body.captcha_key) errorMsg = `${response.status}: captcha required`;
                    } else if (text) {
                        errorMsg = `${response.status}: ${text.slice(0, 120)}`;
                    }

                    return {
                        success: false,
                        status: response.status,
                        redeemerLabel: session.label,
                        error: errorMsg,
                        rateLimited: response.status === 429,
                    };
                }

                if (solves > 0) {
                    log.warn("Redeemer", `${session.label}: Discord refused a solved captcha, body: ${text.slice(0, 200) || "(empty)"}`);
                }

                if (solves >= this.captcha.maxAttempts) {
                    return {
                        success: false,
                        status: response.status,
                        redeemerLabel: session.label,
                        error: `Discord rejected ${this.captcha.maxAttempts} solved captcha(s) for this code`,
                        rateLimited: false,
                    };
                }

                if (this.captcha.provider !== "auto" && this.captcha.provider !== "nitor" && this.captcha.provider !== "harvester" && !this.captcha.apiKey) {
                    return {
                        success: false,
                        status: response.status,
                        redeemerLabel: session.label,
                        error: "Captcha required but no solver API key is set",
                        rateLimited: false,
                    };
                }

                if (this.captcha.provider === "harvester" && !this.captcha.harvesterUrl) {
                    return {
                        success: false,
                        status: response.status,
                        redeemerLabel: session.label,
                        error: "Captcha required but no harvester URL is set",
                        rateLimited: false,
                    };
                }

                solves++;
                log.info("Redeemer", `${session.label} hit a captcha on ${code}, solving (${solves}/${this.captcha.maxAttempts})`);

                const solved = await solveCaptcha(
                    this.captcha.provider,
                    this.captcha.apiKey,
                    challenge,
                    this.isAborted,
                    this.browserSolver,
                    session,
                    this.captcha.harvesterUrl,
                );

                if (!solved.ok) {
                    return {
                        success: false,
                        status: response.status,
                        redeemerLabel: session.label,
                        error: solved.error,
                        rateLimited: false,
                    };
                }

                extra["X-Captcha-Key"] = solved.token;
                if (solved.rqtoken) extra["X-Captcha-Rqtoken"] = solved.rqtoken;
                else delete extra["X-Captcha-Rqtoken"];
            } catch (err) {
                return {
                    success: false,
                    status: -1,
                    redeemerLabel: session.label,
                    error: err instanceof Error ? err.message : String(err),
                    rateLimited: false,
                };
            }
        }
    }
}
