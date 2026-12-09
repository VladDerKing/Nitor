const RETRY_AFTER_CAP_MS = 10_000;

const WEBHOOK_HOSTS = new Set([
    "discord.com",
    "discordapp.com",
    "ptb.discord.com",
    "canary.discord.com",
]);

export function validateWebhookUrl(raw: string): URL | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;

    const url = new URL(trimmed);
    if (url.protocol !== "https:") throw new Error("Webhook must use https.");
    if (!WEBHOOK_HOSTS.has(url.hostname) || !url.pathname.startsWith("/api/webhooks/")) {
        throw new Error("Must be a Discord webhook URL.");
    }
    return url;
}

interface EmbedField {
    name: string;
    value: string;
    inline: boolean;
}

async function post(url: URL, payload: unknown) {
    const target = new URL(url.toString());
    target.searchParams.set("wait", "true");

    const doFetch = () =>
        fetch(target, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10_000),
        });

    let response = await doFetch();

    if (response.status === 429) {
        const body = (await response.json().catch(() => null)) as any;
        const retryAfter = body?.retry_after;
        if (typeof retryAfter === "number" && retryAfter > 0) {
            await new Promise<void>(r =>
                setTimeout(r, Math.min(RETRY_AFTER_CAP_MS, retryAfter * 1000)),
            );
            response = await doFetch();
        }
    }

    if (!response.ok) throw new Error(`Webhook failed: ${response.status}`);
}

let chain: Promise<unknown> = Promise.resolve();

/**
 * Posts a plain gift link to the forward webhook so another client watching
 * that channel can see and redeem it. The link format matches GIFT_REGEX in
 * engine.ts.
 */
export async function sendCodeForwardWebhook(webhookUrl: string, code: string) {
    const url = validateWebhookUrl(webhookUrl);
    if (!url) return;

    const task = () =>
        post(url, {
            username: "Nitor",
            content: `https://discord.gift/${code}`,
            allowed_mentions: { parse: [] },
        });

    const run = chain.then(task, task);
    chain = run.catch(() => {});
    await run;
}

export async function sendClaimWebhook(
    webhookUrl: string,
    result: "claimed" | "failed" | "skipped",
    code: string,
    redeemerLabel: string,
    detectorLabel: string,
    authorName: string,
    giftName: string | null,
    elapsedMs?: number,
    errorMsg?: string,
) {
    const url = validateWebhookUrl(webhookUrl);
    if (!url) return;

    const colors = { claimed: 0x43b581, failed: 0xf04747, skipped: 0x747f8d } as const;
    const titles = {
        claimed: "Claimed gift!",
        failed: "Failed to claim",
        skipped: "Skipped gift",
    } as const;

    const fields: EmbedField[] = [
        { name: "Code", value: `\`${code}\``, inline: true },
        { name: "Redeemer", value: redeemerLabel, inline: true },
        { name: "Detector", value: detectorLabel, inline: true },
    ];
    if (giftName) fields.push({ name: "Gift", value: giftName, inline: true });
    if (authorName) fields.push({ name: "Sent by", value: authorName, inline: true });
    if (elapsedMs !== undefined) fields.push({ name: "Latency", value: `${elapsedMs}ms`, inline: true });
    if (errorMsg) fields.push({ name: "Error", value: errorMsg.slice(0, 200), inline: false });

    const task = () =>
        post(url, {
            username: "Nitor",
            embeds: [
                {
                    title: titles[result],
                    color: colors[result],
                    fields,
                    timestamp: new Date().toISOString(),
                    footer: { text: "Nitor Standalone" },
                },
            ],
            allowed_mentions: { parse: [] },
        });

    const run = chain.then(task, task);
    chain = run.catch(() => {});
    await run;
}
