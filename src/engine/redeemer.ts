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
    private index = 0;

    constructor(sessions: AccountSession[]) {
        this.sessions = sessions;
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
        try {
            const response = await session.fetch(
                `${DISCORD_API}/entitlements/gift-codes/${encodeURIComponent(code)}/redeem`,
                {
                    method: "POST",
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

            let errorMsg = `HTTP ${response.status}`;
            try {
                const body = JSON.parse(text);
                if (body.message) errorMsg = `${response.status}: ${body.message}`;
                if (body.captcha_key) errorMsg = `${response.status}: captcha required`;
            } catch {
                if (text) errorMsg = `${response.status}: ${text.slice(0, 120)}`;
            }

            return {
                success: false,
                status: response.status,
                redeemerLabel: session.label,
                error: errorMsg,
                rateLimited: response.status === 429,
            };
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
