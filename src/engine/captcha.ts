import type { CaptchaConfig } from "./config.js";
import { userAgent } from "./discord.js";
import * as log from "./logger.js";
import type { AccountSession } from "./session.js";

/**
 * 2Captcha documents a 3-5s polling interval and rate-limits or times out
 * tighter loops, so 5s is the one value that is safe across all four services.
 * The 24 poll cap keeps the whole solve inside 120s because an hCaptcha token
 * expires about 1-2 minutes after it is issued, and a token that outlives that
 * is rejected on resubmit however long the solver took to produce it.
 */
const POLL_INTERVAL_MS = 5000;
const MAX_POLLS = 24;

/** One bad poll must not discard a task that is already paid for. */
const MAX_POLL_FAILURES = 3;

/**
 * Codes where polling this task again cannot change the answer: the key, the
 * balance or the task is wrong, or the workers already gave up on it. Only a
 * rate limit or a transport blip earns a retry.
 */
const FATAL_SOLVER_CODES = new Set([
    "ERROR_KEY_DOES_NOT_EXIST",
    "ERROR_ZERO_BALANCE",
    "ERROR_TASK_NOT_SUPPORTED",
    "ERROR_BAD_PARAMETERS",
    "ERROR_IP_NOT_ALLOWED",
    "ERROR_TASK_ABSENT",
    "ERROR_TASK_NOT_FOUND",
    "ERROR_CAPTCHA_UNSOLVABLE",
]);

/**
 * Four services share one API skeleton (createTask / getTaskResult / clientKey,
 * the Anti-Captcha protocol), so only the host, the task-type spelling and how
 * the enterprise rqdata is attached differ. CapMonster takes it as a bare `data`
 * string; the rest wrap it in `enterprisePayload`.
 */
export type CaptchaProvider = "auto" | "nitor" | "nopecha" | "harvester" | "capsolver" | "2captcha" | "anticaptcha" | "capmonster";

/** Paid providers only — the subset the auto chain is allowed to pay for as a last resort. */
export type PaidFallbackProvider = "" | "nopecha" | "capsolver" | "2captcha" | "anticaptcha" | "capmonster";

export function isPaidFallbackProvider(value: unknown): value is PaidFallbackProvider {
    return value === "" || value === "nopecha" || value === "capsolver" || value === "2captcha" || value === "anticaptcha" || value === "capmonster";
}

/**
 * Injected by the Electron main process; solves inside a real browser window.
 * Takes the session because hCaptcha binds a token to the address and profile
 * that produced it, so the window has to sit on the same proxy as the account
 * that will submit the token.
 */
export type BrowserSolver = (
    challenge: CaptchaChallenge,
    isAborted: () => boolean,
    session: AccountSession,
) => Promise<CaptchaSolution>;

interface ProviderSpec {
    label: string;
    baseUrl: string;
    taskType: string;
    rqdataMode: "enterprisePayload" | "data";
}

export const CAPTCHA_PROVIDERS: Record<Exclude<CaptchaProvider, "auto" | "nitor" | "nopecha" | "harvester">, ProviderSpec> = {
    capsolver: {
        label: "CapSolver",
        baseUrl: "https://api.capsolver.com",
        taskType: "HCaptchaTaskProxyLess",
        rqdataMode: "enterprisePayload",
    },
    "2captcha": {
        label: "2Captcha",
        baseUrl: "https://api.2captcha.com",
        taskType: "HCaptchaTaskProxyless",
        rqdataMode: "enterprisePayload",
    },
    anticaptcha: {
        label: "Anti-Captcha",
        baseUrl: "https://api.anti-captcha.com",
        taskType: "HCaptchaTaskProxyless",
        rqdataMode: "enterprisePayload",
    },
    capmonster: {
        label: "CapMonster",
        baseUrl: "https://api.capmonster.cloud",
        taskType: "HCaptchaTaskProxyless",
        rqdataMode: "data",
    },
};

export function isCaptchaProvider(value: unknown): value is CaptchaProvider {
    return typeof value === "string"
        && (value === "auto" || value === "nitor" || value === "nopecha" || value === "harvester" || value in CAPTCHA_PROVIDERS);
}

/** Discord's hCaptcha challenge, as returned in a 400 join body. */
export interface CaptchaChallenge {
    sitekey: string;
    rqdata: string | null;
    rqtoken: string | null;
    service: string;
}

export type CaptchaSolution =
    | { ok: true; token: string; rqtoken: string | null; }
    | { ok: false; error: string; };

interface CreateTaskResponse {
    errorId: number;
    errorCode?: string;
    errorDescription?: string;
    taskId?: string;
}

interface TaskResultResponse {
    errorId: number;
    errorCode?: string;
    errorDescription?: string;
    status?: "idle" | "processing" | "ready" | "failed";
    solution?: { gRecaptchaResponse?: string; token?: string; useragent?: string; };
}

/** Pulls the captcha fields out of a failed join body, or null if it was not a captcha. */
export function readChallenge(body: unknown): CaptchaChallenge | null {
    if (typeof body !== "object" || body === null) return null;

    const data = body as Record<string, unknown>;
    const sitekey = data.captcha_sitekey;
    if (typeof sitekey !== "string" || !sitekey) return null;

    return {
        sitekey,
        rqdata: typeof data.captcha_rqdata === "string" ? data.captcha_rqdata : null,
        rqtoken: typeof data.captcha_rqtoken === "string" ? data.captcha_rqtoken : null,
        service: typeof data.captcha_service === "string" ? data.captcha_service : "hcaptcha",
    };
}

function sleep(ms: number) {
    return new Promise<void>(resolve => setTimeout(resolve, ms));
}

/**
 * A signal that trips on the timeout or as soon as the run is stopped. Without
 * the second half, stopping still waits out a 20s solver request that nothing
 * will read. `release` must run in a finally, or the poll leaks.
 */
function abortableSignal(isAborted: () => boolean, timeoutMs: number) {
    const stopped = new AbortController();
    const watch = setInterval(() => {
        if (isAborted()) stopped.abort(new Error("Run stopped"));
    }, 250);

    return {
        signal: AbortSignal.any([stopped.signal, AbortSignal.timeout(timeoutMs)]),
        release: () => clearInterval(watch),
    };
}

/**
 * Solves a Discord hCaptcha and returns the token to resend in X-Captcha-Key.
 * Discord's hCaptcha is enterprise and invisible, so the rqdata has to be passed
 * through or the solved token is rejected on resubmit.
 */
export async function solveCaptcha(
    config: CaptchaConfig,
    challenge: CaptchaChallenge,
    /** Checked between polls so stopping a run does not wait out the whole solve. */
    isAborted: () => boolean = () => false,
    browserSolver?: BrowserSolver,
    session?: AccountSession,
): Promise<CaptchaSolution> {
    if (config.provider === "auto") {
        return solveWithAutoChain(config, challenge, isAborted, browserSolver, session);
    }

    if (config.provider === "nitor") {
        if (!browserSolver) return { ok: false, error: "Built-in solver is only available in the desktop app" };
        if (!session) return { ok: false, error: "Built-in solver needs an account session to match the route" };
        return browserSolver(challenge, isAborted, session);
    }

    if (config.provider === "nopecha") {
        if (!config.nopechaKey) return { ok: false, error: "No NopeCHA key set" };
        return solveWithNopecha(config.nopechaKey, challenge, isAborted);
    }

    if (config.provider === "harvester") {
        return solveWithHarvester(config.harvesterUrl, challenge, isAborted);
    }

    if (!config.apiKey) return { ok: false, error: "No captcha API key set" };
    if (challenge.service !== "hcaptcha") {
        return { ok: false, error: `Unsupported captcha service: ${challenge.service}` };
    }

    const spec = CAPTCHA_PROVIDERS[config.provider];

    if (isAborted()) return { ok: false, error: `${spec.label} solve abandoned, run stopped` };

    const taskId = await createTask(spec, config.apiKey, challenge, isAborted);
    if (!taskId.ok) return taskId;

    let failures = 0;

    for (let poll = 0; poll < MAX_POLLS; poll++) {
        await sleep(POLL_INTERVAL_MS);

        if (isAborted()) return { ok: false, error: `${spec.label} solve abandoned, run stopped` };

        const result = await pollTask(spec, config.apiKey, taskId.taskId, isAborted);

        if (isAborted()) return { ok: false, error: `${spec.label} solve abandoned, run stopped` };

        if (!result.ok) {
            // A rate limit or a network blip says nothing about the task, which
            // is already paid for, so only a run of failures abandons it.
            if (result.fatal || ++failures >= MAX_POLL_FAILURES) return result;
            log.warn("Captcha", `${spec.label} poll failed (${failures}/${MAX_POLL_FAILURES}): ${result.error}`);
            continue;
        }

        failures = 0;

        if (result.status === "ready") {
            const token = result.token;
            if (!token) return { ok: false, error: `${spec.label} returned an empty token` };

            // hCaptcha ties a token to the browser that solved it. If the solver
            // ignored the user agent it was given, the token is bound to theirs
            // and Discord rejects it, which is otherwise invisible.
            if (result.useragent && result.useragent !== userAgent()) {
                log.warn("Captcha", `${spec.label} solved with its own user agent, not the one sent. Token may be rejected: ${result.useragent}`);
            }

            return { ok: true, token, rqtoken: challenge.rqtoken };
        }

        if (result.status === "failed") {
            return { ok: false, error: `${spec.label} failed to solve the captcha` };
        }
    }

    return { ok: false, error: `${spec.label} timed out after ${MAX_POLLS * POLL_INTERVAL_MS / 1000}s` };
}

function buildTask(spec: ProviderSpec, challenge: CaptchaChallenge) {
    const task: Record<string, unknown> = {
        type: spec.taskType,
        websiteURL: "https://discord.com",
        websiteKey: challenge.sitekey,
        isInvisible: true,
        userAgent: userAgent(),
    };

    if (challenge.rqdata) {
        if (spec.rqdataMode === "enterprisePayload") task.enterprisePayload = { rqdata: challenge.rqdata };
        else task.data = challenge.rqdata;
    }

    return task;
}

async function createTask(
    spec: ProviderSpec,
    apiKey: string,
    challenge: CaptchaChallenge,
    isAborted: () => boolean,
): Promise<{ ok: true; taskId: string; } | { ok: false; error: string; }> {
    const { signal, release } = abortableSignal(isAborted, 20_000);

    try {
        const response = await fetch(`${spec.baseUrl}/createTask`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ clientKey: apiKey, task: buildTask(spec, challenge) }),
            signal,
        });

        const data = (await response.json()) as CreateTaskResponse;

        if (data.errorId !== 0 || !data.taskId) {
            return { ok: false, error: providerError(spec, data) };
        }

        log.info("Captcha", `${spec.label} task created: ${data.taskId}`);
        return { ok: true, taskId: data.taskId };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
        release();
    }
}

async function pollTask(
    spec: ProviderSpec,
    apiKey: string,
    taskId: string,
    isAborted: () => boolean,
): Promise<
    | { ok: true; status: "processing" | "idle"; }
    | { ok: true; status: "ready"; token: string | undefined; useragent: string | undefined; }
    | { ok: true; status: "failed"; }
    | { ok: false; error: string; fatal: boolean; }
> {
    const { signal, release } = abortableSignal(isAborted, 20_000);

    try {
        const response = await fetch(`${spec.baseUrl}/getTaskResult`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ clientKey: apiKey, taskId }),
            signal,
        });

        const data = (await response.json()) as TaskResultResponse;

        if (data.errorId !== 0) {
            return {
                ok: false,
                error: providerError(spec, data),
                fatal: data.errorCode ? FATAL_SOLVER_CODES.has(data.errorCode) : false,
            };
        }

        if (data.status === "ready") {
            return {
                ok: true,
                status: "ready",
                token: data.solution?.gRecaptchaResponse ?? data.solution?.token,
                useragent: data.solution?.useragent,
            };
        }

        if (data.status === "failed") return { ok: true, status: "failed" };

        return { ok: true, status: "processing" };
    } catch (err) {
        // A transport error is worth another poll, unlike a refusal from the API.
        return { ok: false, error: err instanceof Error ? err.message : String(err), fatal: false };
    } finally {
        release();
    }
}

/**
 * Solves through a running CaptchaHarvester instance. The harvester's task API
 * handles per-request rqdata: POST creates a solve task bound to that rqdata,
 * and GET with ?wait= long-polls until the human solves it in the harvester
 * window. The apiKey field carries the harvester URL (e.g. http://127.0.0.1:5000).
 */
async function solveWithHarvester(
    harvesterUrl: string,
    challenge: CaptchaChallenge,
    isAborted: () => boolean,
): Promise<CaptchaSolution> {
    if (!harvesterUrl) return { ok: false, error: "No harvester URL set" };

    const base = harvesterUrl.replace(/\/+$/, "");
    const domain = "discord.com";

    if (challenge.rqdata) {
        return solveHarvesterTask(base, domain, challenge, isAborted);
    }

    return solveHarvesterQueue(base, domain, challenge, isAborted);
}

async function solveHarvesterTask(
    base: string,
    domain: string,
    challenge: CaptchaChallenge,
    isAborted: () => boolean,
): Promise<CaptchaSolution> {
    let taskId: string;

    try {
        const response = await fetch(`${base}/${domain}/tasks`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ rqdata: challenge.rqdata, ttl: 120 }),
            signal: AbortSignal.timeout(10_000),
        });

        if (response.status !== 201 && !response.ok) {
            return { ok: false, error: `Harvester task create failed: HTTP ${response.status}` };
        }

        const data = await response.json() as { id?: string; };
        if (!data.id) return { ok: false, error: "Harvester returned no task id" };
        taskId = data.id;
    } catch (err) {
        return { ok: false, error: `Harvester unreachable: ${err instanceof Error ? err.message : String(err)}` };
    }

    log.info("Captcha", `Harvester task ${taskId} created, waiting for solve`);

    for (let poll = 0; poll < MAX_POLLS; poll++) {
        if (isAborted()) return { ok: false, error: "Harvester solve abandoned, run stopped" };

        try {
            const response = await fetch(`${base}/${domain}/tasks/${taskId}?wait=5`, {
                signal: AbortSignal.timeout(15_000),
            });

            if (response.status === 200) {
                const token = (await response.text()).trim();
                if (token) {
                    log.info("Captcha", "Harvester produced a token");
                    return { ok: true, token, rqtoken: challenge.rqtoken };
                }
            }

            if (response.status === 422) {
                const body = await response.json().catch(() => ({})) as { error?: string; };
                return { ok: false, error: `Harvester task failed: ${body.error ?? "unknown"}` };
            }

            if (response.status === 410) {
                return { ok: false, error: "Harvester task expired" };
            }

            // 202 = still solving, 404 = unknown task
            if (response.status === 404) {
                return { ok: false, error: "Harvester task not found" };
            }
        } catch {
            // Network blip, retry
        }

        await sleep(POLL_INTERVAL_MS);
    }

    return { ok: false, error: `Harvester timed out after ${MAX_POLLS * POLL_INTERVAL_MS / 1000}s` };
}

async function solveHarvesterQueue(
    base: string,
    domain: string,
    challenge: CaptchaChallenge,
    isAborted: () => boolean,
): Promise<CaptchaSolution> {
    for (let poll = 0; poll < MAX_POLLS; poll++) {
        if (isAborted()) return { ok: false, error: "Harvester solve abandoned, run stopped" };

        try {
            const response = await fetch(`${base}/${domain}/token?wait=5`, {
                signal: AbortSignal.timeout(15_000),
            });

            if (response.status === 200) {
                const token = (await response.text()).trim();
                if (token) {
                    log.info("Captcha", "Harvester produced a token from queue");
                    return { ok: true, token, rqtoken: challenge.rqtoken };
                }
            }

            // 418 = no token ready yet
        } catch {
            // Network blip, retry
        }

        await sleep(POLL_INTERVAL_MS);
    }

    return { ok: false, error: `Harvester queue timed out after ${MAX_POLLS * POLL_INTERVAL_MS / 1000}s` };
}

function providerError(spec: ProviderSpec, data: CreateTaskResponse | TaskResultResponse): string {
    const parts = [data.errorCode, data.errorDescription].filter(Boolean);
    return parts.length > 0 ? `${spec.label}: ${parts.join(" - ")}` : `${spec.label} returned an unknown error`;
}

/**
 * Walks the solver layers in order of speed and cost: free layers first, then
 * the paid fallback the user explicitly opted into. Each layer is skipped when
 * its prerequisites are missing, so the chain reports a concrete reason when it
 * cannot solve rather than a generic timeout.
 *
 * Order: built-in invisible window → NopeCHA (free tier, visual-capable) →
 * CaptchaHarvester (human-in-loop) → paid fallback (user-picked).
 */
async function solveWithAutoChain(
    config: CaptchaConfig,
    challenge: CaptchaChallenge,
    isAborted: () => boolean,
    browserSolver?: BrowserSolver,
    session?: AccountSession,
): Promise<CaptchaSolution> {
    // Every layer's outcome, whether it was skipped or tried and failed, so the
    // caller gets a reason rather than a bare "exhausted".
    const reasons: string[] = [];

    if (browserSolver && session) {
        log.info("Captcha", "Auto chain: trying built-in invisible solver");
        const built = await browserSolver(challenge, isAborted, session);
        if (built.ok) return built;
        log.warn("Captcha", `Built-in solver failed: ${built.error}, falling through`);
        // A stopped run is not a solver failure, so it short-circuits rather
        // than paying for the next layer.
        if (isAborted()) return built;
        reasons.push(`built-in: ${built.error}`);
    } else {
        reasons.push(browserSolver ? "built-in needs an account session" : "built-in is desktop-app only");
    }

    if (config.nopechaKey) {
        log.info("Captcha", "Auto chain: falling back to NopeCHA");
        const noped = await solveWithNopecha(config.nopechaKey, challenge, isAborted);
        if (noped.ok) return noped;
        log.warn("Captcha", `NopeCHA failed: ${noped.error}`);
        if (isAborted()) return noped;
        reasons.push(`nopecha: ${noped.error}`);
    } else {
        reasons.push("no NopeCHA key set");
    }

    if (config.harvesterUrl) {
        log.info("Captcha", "Auto chain: falling back to Harvester");
        const harvested = await solveWithHarvester(config.harvesterUrl, challenge, isAborted);
        if (harvested.ok) return harvested;
        log.warn("Captcha", `Harvester failed: ${harvested.error}`);
        if (isAborted()) return harvested;
        reasons.push(`harvester: ${harvested.error}`);
    } else {
        reasons.push("no harvester URL set");
    }

    // Paid last: only when the user explicitly opted in by setting paidFallback
    // AND supplied the credentials for it. NopeCHA uses its own key so the
    // nopechaKey would already have been tried above.
    if (config.paidFallback && config.paidFallback !== "nopecha" && config.apiKey) {
        log.info("Captcha", `Auto chain: falling back to paid provider ${config.paidFallback}`);
        const spec = CAPTCHA_PROVIDERS[config.paidFallback];
        const paid = await solvePaid(spec, config.apiKey, challenge, isAborted);
        if (paid.ok) return paid;
        log.warn("Captcha", `${spec.label} failed: ${paid.error}`);
        if (isAborted()) return paid;
        reasons.push(`${spec.label}: ${paid.error}`);
    } else if (config.paidFallback === "nopecha") {
        // nopechaKey already handled above; nothing to retry here. No reason pushed.
    } else if (config.paidFallback) {
        reasons.push(`paid fallback (${config.paidFallback}) set but apiKey missing`);
    }

    return { ok: false, error: `Auto chain exhausted — ${reasons.join("; ")}` };
}

/**
 * Factored out of solveCaptcha's paid branch so the auto chain can reuse it
 * without re-entering the top-level dispatch. Owns the task-create and
 * polling loop; returns the same CaptchaSolution the dispatch does.
 */
async function solvePaid(
    spec: ProviderSpec,
    apiKey: string,
    challenge: CaptchaChallenge,
    isAborted: () => boolean,
): Promise<CaptchaSolution> {
    if (challenge.service !== "hcaptcha") {
        return { ok: false, error: `Unsupported captcha service: ${challenge.service}` };
    }

    if (isAborted()) return { ok: false, error: `${spec.label} solve abandoned, run stopped` };

    const taskId = await createTask(spec, apiKey, challenge, isAborted);
    if (!taskId.ok) return taskId;

    let failures = 0;

    for (let poll = 0; poll < MAX_POLLS; poll++) {
        await sleep(POLL_INTERVAL_MS);

        if (isAborted()) return { ok: false, error: `${spec.label} solve abandoned, run stopped` };

        const result = await pollTask(spec, apiKey, taskId.taskId, isAborted);

        if (isAborted()) return { ok: false, error: `${spec.label} solve abandoned, run stopped` };

        if (!result.ok) {
            if (result.fatal || ++failures >= MAX_POLL_FAILURES) return result;
            log.warn("Captcha", `${spec.label} poll failed (${failures}/${MAX_POLL_FAILURES}): ${result.error}`);
            continue;
        }

        failures = 0;

        if (result.status === "ready") {
            const token = result.token;
            if (!token) return { ok: false, error: `${spec.label} returned an empty token` };

            if (result.useragent && result.useragent !== userAgent()) {
                log.warn("Captcha", `${spec.label} solved with its own user agent, not the one sent. Token may be rejected: ${result.useragent}`);
            }

            return { ok: true, token, rqtoken: challenge.rqtoken };
        }

        if (result.status === "failed") {
            return { ok: false, error: `${spec.label} failed to solve the captcha` };
        }
    }

    return { ok: false, error: `${spec.label} timed out after ${MAX_POLLS * POLL_INTERVAL_MS / 1000}s` };
}

/**
 * NopeCHA's HTTP API: POST /token with a JSON body, poll GET /token?id= until
 * the response carries `data` (the solved token) rather than an `error` field.
 * The library sends whatever JSON the caller passes; rqdata is sent as `data`
 * on the guess that NopeCHA follows the same field name the Anti-Captcha-style
 * APIs use. This is unverified — NopeCHA's public docs 404 and the npm library
 * names no hCaptcha-specific keys. If the name is wrong the solve just returns
 * an empty/invalid token and fails like any other miss.
 *
 * Caveat for Discord specifically: hCaptcha binds the token to the UA that
 * solved it, and NopeCHA solves on its own infrastructure with no UA control,
 * so a token that comes back here may still be rejected on resubmit. The
 * built-in window solver is the one that keeps the UA and route aligned.
 */
async function solveWithNopecha(
    key: string,
    challenge: CaptchaChallenge,
    isAborted: () => boolean,
): Promise<CaptchaSolution> {
    if (challenge.service !== "hcaptcha") {
        return { ok: false, error: `Unsupported captcha service: ${challenge.service}` };
    }

    const base = "https://api.nopecha.com";
    const headers = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${key}`,
    };

    let jobId: string;
    try {
        const body: Record<string, unknown> = {
            type: "hcaptcha",
            sitekey: challenge.sitekey,
            url: "https://discord.com",
        };
        if (challenge.rqdata) body.data = challenge.rqdata;

        const create = await fetch(`${base}/token/`, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(20_000),
        });

        const data = await create.json().catch(() => null) as { data?: string; error?: string; message?: string; } | null;
        if (!create.ok || !data?.data) {
            const detail = data?.message ?? data?.error ?? `HTTP ${create.status}`;
            return { ok: false, error: `NopeCHA create failed: ${detail}` };
        }
        jobId = data.data;
        log.info("Captcha", `NopeCHA task created: ${jobId}`);
    } catch (err) {
        return { ok: false, error: `NopeCHA create errored: ${err instanceof Error ? err.message : String(err)}` };
    }

    // NopeCHA's own library uses 1s sleep up to 180 polls. 2s is friendlier and
    // still inside the token's useful lifetime at the 48-poll cap below.
    const pollMs = 2_000;
    const maxPolls = 48;

    for (let poll = 0; poll < maxPolls; poll++) {
        await sleep(pollMs);

        if (isAborted()) return { ok: false, error: "NopeCHA solve abandoned, run stopped" };

        try {
            const result = await fetch(`${base}/token/?id=${encodeURIComponent(jobId)}`, {
                method: "GET",
                headers,
                signal: AbortSignal.timeout(15_000),
            });

            // 409 = still working. The library treats this as a retry signal.
            if (result.status === 409) continue;

            const data = await result.json().catch(() => null) as { data?: string; error?: string; message?: string; } | null;
            if (!result.ok || !data) {
                return { ok: false, error: `NopeCHA poll failed: HTTP ${result.status}` };
            }
            if (data.error) {
                return { ok: false, error: `NopeCHA poll error: ${data.message ?? data.error}` };
            }
            if (data.data) {
                return { ok: true, token: data.data, rqtoken: challenge.rqtoken };
            }
            // Neither error nor data: keep polling.
        } catch (err) {
            log.warn("Captcha", `NopeCHA poll blip: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    return { ok: false, error: `NopeCHA timed out after ${(maxPolls * pollMs) / 1000}s` };
}
