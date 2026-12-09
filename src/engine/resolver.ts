import { DISCORD_API } from "./discord.js";
import type { AccountSession } from "./session.js";

/** Only these really mean "this code does not exist". 401 and 429 say nothing about it. */
const INVALID_STATUSES = new Set([400, 404]);

export interface GiftResolution {
    status: "ok" | "invalid" | "error";
    exhausted: boolean;
    name: string | null;
}

/**
 * Asks Discord what a gift code is without redeeming it.
 *
 * The endpoint needs an authenticated user, so a session is required: calling
 * it bare returns 401 and every lookup would report `error`.
 */
export async function resolveGift(
    code: string,
    session: AccountSession,
): Promise<GiftResolution> {
    try {
        const response = await session.fetch(
            `${DISCORD_API}/entitlements/gift-codes/${encodeURIComponent(code)}?with_application=false&with_subscription_plan=true`,
            { signal: AbortSignal.timeout(10_000) },
        );

        if (!response.ok) {
            return {
                status: INVALID_STATUSES.has(response.status) ? "invalid" : "error",
                exhausted: false,
                name: null,
            };
        }

        const body = (await response.json()) as any;

        const exhausted =
            body.redeemed === true ||
            (typeof body.uses === "number" &&
                typeof body.max_uses === "number" &&
                body.max_uses > 0 &&
                body.uses >= body.max_uses);

        const name: string | null =
            body.subscription_plan?.name ?? body.store_listing?.sku?.name ?? null;

        return { status: "ok", exhausted, name };
    } catch {
        return { status: "error", exhausted: false, name: null };
    }
}
