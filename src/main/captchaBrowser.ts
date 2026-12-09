import { BrowserWindow, session } from "electron";

import type { CaptchaChallenge, CaptchaSolution } from "../engine/captcha.js";
import { secChUa, userAgent } from "../engine/discord.js";
import * as log from "../engine/logger.js";
import type { AccountSession } from "../engine/session.js";
import { startProxyRelay, type ProxyRelay } from "./proxyRelay.js";

const SOLVE_TIMEOUT_MS = 120_000;

/**
 * How long a solve will sit behind another one before giving up. Solves are
 * serialised, so without a ceiling a burst of codes queues up behind a visual
 * challenge and opens windows for codes that expired minutes earlier.
 */
const MAX_QUEUE_WAIT_MS = 45_000;

/**
 * One reused partition per account, not one per solve and not one shared by
 * all of them. hCaptcha scores a profile partly on its history, so a jar that
 * survives between joins passes more often than a blank profile each time; but
 * sharing a single profile across accounts on different proxies would show one
 * browser jumping address, which is worse than having no history at all.
 */
function partitionFor(account: AccountSession) {
    return `persist:nitor-captcha-${account.id}`;
}

/**
 * Solves run strictly one at a time. The protocol handler and the header
 * injector are registered per solve on a session two solves can share, so
 * overlapping runs would fight over them. Turning the second one away dropped
 * claims whenever two codes landed together, so they queue instead.
 */
let solveChain: Promise<unknown> = Promise.resolve();

/**
 * Consecutive solve failures per account. A partition that fails repeatedly has
 * almost certainly been flagged by hCaptcha, and a solver does not clean a
 * flagged session. At FLAG_RESET_THRESHOLD, the partition's storage is cleared
 * before the next solve so the account starts with a fresh cookie jar and risk
 * score. Reset to zero on any successful solve.
 */
const flagStreak = new Map<string, number>();
const FLAG_RESET_THRESHOLD = 3;

/**
 * Path to an unpacked captcha-solver extension to load into the solver window,
 * set from the captcha config. Lets a no-key extension (hektCaptcha, NopeCHA
 * free, etc.) solve in-place. Electron does not persist loaded extensions
 * across boots, so this is tracked here and (re)loaded per partition on demand.
 */
let captchaExtensionPath = "";
export function setCaptchaExtension(path: string): void {
    captchaExtensionPath = path.trim();
}

/** Partitions an extension has already been loaded into this boot, to skip reloads. */
const extensionLoaded = new Set<string>();

async function ensureExtension(ses: Electron.Session, partition: string): Promise<void> {
    if (!captchaExtensionPath) return;

    const key = `${partition}::${captchaExtensionPath}`;
    if (extensionLoaded.has(key)) return;

    try {
        const ext = await ses.loadExtension(captchaExtensionPath, { allowFileAccess: true });
        extensionLoaded.add(key);
        log.info("Captcha", `Loaded solver extension "${ext.name}" ${ext.version} into the solver window`);
    } catch (err) {
        // A bad path or an unsupported MV3 API should not kill the solve: the
        // invisible pass may still work without the extension.
        log.warn("Captcha", `Could not load solver extension from ${captchaExtensionPath}: ${err instanceof Error ? err.message : String(err)}`);
    }
}

function buildHtml(sitekey: string, rqdata: string | null): string {
    const sitekeyJson = JSON.stringify(sitekey);
    const rqdataJson = JSON.stringify(rqdata);

    return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>Nitor — Captcha</title>
<script>
    // Fingerprint shims: hCaptcha's risk engine reads these before scoring the
    // session. A missing or "true" webdriver flag is a strong bot signal; the
    // other overrides line the invisible-window profile up with a plain
    // Chrome-on-Windows session.
    try {
        // false, not undefined: real Chrome reports false here, so returning
        // undefined would invent a fingerprint no browser produces.
        Object.defineProperty(navigator, "webdriver", { get: function () { return false; }, configurable: true });
        Object.defineProperty(navigator, "languages", { get: function () { return ["en-US", "en"]; }, configurable: true });
        Object.defineProperty(navigator, "platform", { get: function () { return "Win32"; }, configurable: true });
        Object.defineProperty(navigator, "hardwareConcurrency", { get: function () { return 8; }, configurable: true });
        Object.defineProperty(navigator, "deviceMemory", { get: function () { return 8; }, configurable: true });
        Object.defineProperty(navigator, "maxTouchPoints", { get: function () { return 0; }, configurable: true });
        // Chrome exposes a non-empty plugins array even in headless-less sessions.
        Object.defineProperty(navigator, "plugins", {
            get: function () { return [{ name: "PDF Viewer" }, { name: "Chrome PDF Viewer" }, { name: "Chromium PDF Viewer" }]; },
            configurable: true,
        });
        // window.chrome is a loose signal, but an undefined one is cheap to flag.
        if (!window.chrome) window.chrome = { runtime: {} };
        // navigator.connection reports network type in real Chrome. hCaptcha
        // reads it to tell a desktop profile from a "no connection info" bot.
        if (!navigator.connection) {
            Object.defineProperty(navigator, "connection", {
                get: function () { return { effectiveType: "4g", rtt: 50, downlink: 10, saveData: false }; },
                configurable: true,
            });
        }
        // Permissions API: a bot that never implements it fails the Notification
        // check that hCaptcha has been documented running.
        if (navigator.permissions && navigator.permissions.query) {
            var origQuery = navigator.permissions.query.bind(navigator.permissions);
            navigator.permissions.query = function (p) {
                if (p && p.name === "notifications") {
                    return Promise.resolve({ state: Notification.permission === "denied" ? "denied" : "prompt", onchange: null });
                }
                return origQuery(p);
            };
        }
    } catch (err) {
        console.log("fingerprint shim error: " + String(err));
    }
</script>
<style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
        display: flex;
        align-items: center;
        justify-content: center;
        height: 100vh;
        background: #1a1a2e;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color: #c8c8d4;
    }
    #wrap {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 16px;
    }
    #status { font-size: 13px; opacity: 0.7; }
</style>
</head>
<body>
<div id="wrap">
    <div id="status">Solving…</div>
    <div id="hcap"></div>
</div>
<script src="https://js.hcaptcha.com/1/api.js?onload=__onHcaptchaLoad&render=explicit" async defer></script>
<script>
    var SITEKEY = ${sitekeyJson};
    var RQDATA = ${rqdataJson};

    window.onerror = function (msg, src, line) {
        console.log("page onerror: " + msg + " @" + src + ":" + line);
    };
    window.addEventListener("unhandledrejection", function (e) {
        var r = e.reason;
        console.log("page unhandledrejection: " + ((r && r.message) || String(r)));
    });

    function __onHcaptchaLoad() {
        try {
            var config = {
                sitekey: SITEKEY,
                size: "invisible",
                callback: function (token) {
                    document.getElementById("status").textContent = "Solved!";
                    console.log("NITOR:SOLVED:" + token);
                },
                "open-callback": function () {
                    console.log("NITOR:SHOW");
                },
                "close-callback": function () {
                    console.log("hcaptcha close-callback fired");
                },
                "expired-callback": function () {
                    console.log("hcaptcha expired-callback fired");
                },
                "chalexpired-callback": function () {
                    console.log("NITOR:FAILED:Challenge expired");
                },
                "error-callback": function (err) {
                    console.log("NITOR:FAILED:" + String(err || "unknown"));
                },
            };

            // Discord's hCaptcha is enterprise, so the rqdata from the 400 body
            // has to ride along or the solved token is refused on resubmit.
            // hCaptcha reads it from the render config and again from execute;
            // both are set because which one applies varies by widget build.
            if (RQDATA) config.rqdata = RQDATA;

            var wid = hcaptcha.render("hcap", config);

            var opts = { async: true };
            if (RQDATA) opts.rqdata = RQDATA;

            // Short settle before execute. A widget fired the instant it mounts
            // is a weak bot signal, so a small random delay is cheap insurance.
            // Kept to 300-700ms: the claim path is latency-sensitive, and the
            // invisible pass is the common case, so a long delay would tax every
            // solve to hedge the rare visual one.
            //
            // No synthetic mousemove here: dispatched MouseEvents carry
            // isTrusted:false, which hCaptcha's behavioural collector discards,
            // so it would cost code without moving the score.
            var settle = 300 + Math.floor(Math.random() * 400);
            setTimeout(function () {
                var run = hcaptcha.execute(wid, opts);
                if (run && typeof run.then === "function") {
                    run.then(function (res) {
                        var token = res && (res.response || res.token);
                        if (token) console.log("NITOR:SOLVED:" + token);
                    }).catch(function (err) {
                        console.log("NITOR:FAILED:" + String(err || "execute rejected"));
                    });
                }
            }, settle);
        } catch (err) {
            console.log("NITOR:FAILED:" + String(err));
        }
    }
</script>
</body>
</html>`;
}

/**
 * Solves an hCaptcha challenge in a real Chromium window instead of paying a
 * solver API.
 *
 * Discord's sitekey is registered against discord.com, so the page is served
 * from that origin through a session protocol handler; a file:// or localhost
 * origin is rejected by hCaptcha outright. Invisible mode passes without any
 * interaction when the profile looks clean enough, and the window is only shown
 * if hCaptcha decides to put up a visual challenge.
 */
export function solveCaptchaInBrowser(
    challenge: CaptchaChallenge,
    isAborted: () => boolean,
    account: AccountSession,
): Promise<CaptchaSolution> {
    const queuedAt = Date.now();
    const run = solveChain.then(() => runSolve(challenge, isAborted, account, queuedAt));

    // The chain is swallowed separately: a rejection left on it would be
    // inherited by every solve queued after this one.
    solveChain = run.catch(() => undefined);

    return run;
}

async function runSolve(
    challenge: CaptchaChallenge,
    isAborted: () => boolean,
    account: AccountSession,
    queuedAt: number,
): Promise<CaptchaSolution> {
    if (challenge.service !== "hcaptcha") {
        return { ok: false, error: `Unsupported captcha service: ${challenge.service}` };
    }

    // A solve that waited its turn while the run was stopped should not open a
    // window just to be torn down.
    if (isAborted()) return { ok: false, error: "Captcha solve abandoned, run stopped" };

    // One visual challenge ahead in the queue can burn SOLVE_TIMEOUT_MS, and a
    // gift code is dead long before that. Give up rather than open a window for
    // a code nobody can still claim.
    const waited = Date.now() - queuedAt;
    if (waited > MAX_QUEUE_WAIT_MS) {
        return {
            ok: false,
            error: `Waited ${Math.round(waited / 1000)}s behind another captcha, past the ${MAX_QUEUE_WAIT_MS / 1000}s limit`,
        };
    }

    const partition = partitionFor(account);
    const ses = session.fromPartition(partition);
    const html = buildHtml(challenge.sitekey, challenge.rqdata);

    // Load the user's own captcha-solver extension into this partition, if one
    // is configured, before the challenge page renders. It then solves in-place
    // with no API key, on the account's own UA and route.
    await ensureExtension(ses, partition);

    // Burnt partitions don't un-burn. If this account's last few solves all
    // failed, reset the jar before this attempt instead of letting the flagged
    // state carry forward forever. A solver does not clean a flagged session.
    const streak = flagStreak.get(account.id) ?? 0;
    if (streak >= FLAG_RESET_THRESHOLD) {
        try {
            await ses.clearStorageData();
            log.info("Captcha", `Partition reset for ${account.label} after ${streak} consecutive solve failures`);
            flagStreak.set(account.id, 0);
        } catch (err) {
            log.warn("Captcha", `Partition reset for ${account.label} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    ses.setUserAgent(userAgent());

    // hCaptcha scores the request headers as part of its risk check. Injecting
    // the Chrome-Windows sec-ch-ua triplet and an Accept-Language that matches
    // navigator.languages above keeps the HTTP fingerprint and the JS
    // fingerprint from contradicting each other.
    ses.webRequest.onBeforeSendHeaders((details, callback) => {
        const headers = { ...details.requestHeaders };
        headers["Accept-Language"] = "en-US,en;q=0.9";
        headers["sec-ch-ua"] = secChUa();
        headers["sec-ch-ua-mobile"] = "?0";
        headers["sec-ch-ua-platform"] = "\"Windows\"";
        callback({ requestHeaders: headers });
    });

    // The window has to leave from the same address as the account, or hCaptcha
    // issues a token bound to this machine while the join that submits it comes
    // from the proxy. The relay is what carries the credentials, since Chromium
    // will not take them for this kind of request.
    let relay: ProxyRelay | null = null;

    if (account.proxy) {
        try {
            relay = await startProxyRelay(account.proxy);
            await ses.setProxy({ proxyRules: `http://127.0.0.1:${relay.port}` });
            log.info("Captcha", `Solver window routed through ${account.proxy.label} for ${account.label}`);
        } catch (err) {
            // The injector is already armed at this point, so bailing out here
            // has to clear it too or it outlives the solve.
            ses.webRequest.onBeforeSendHeaders(null);
            await relay?.close();
            return {
                ok: false,
                error: `Could not put the solver window on ${account.proxy.label}: ${err instanceof Error ? err.message : String(err)}`,
            };
        }
    } else {
        // The partition is reused, so a proxy removed from the account has to be
        // cleared or the window keeps using the previous one.
        await ses.setProxy({ mode: "direct" });
    }

    // Warm up the partition with plain visits before the challenge page
    // renders, so the __dcfduid / __sdcfduid cookies, any CF marker, and the
    // hCaptcha first-party cookie jar land first. A brand-new partition
    // arriving straight at the sitekey page reads as "no history", which
    // depresses the invisible-mode pass rate. This runs before the protocol
    // handler is registered, so each hop goes directly on the proxy set above.
    const warmupTargets = [
        "https://discord.com/app",
        "https://hcaptcha.com/privacy",
    ];
    for (const target of warmupTargets) {
        try {
            const warm = await ses.fetch(target, {
                method: "GET",
                headers: { "User-Agent": userAgent() },
            });
            log.info("Captcha", `Warm-up ${target} -> ${warm.status} for ${account.label}`);
        } catch (err) {
            log.warn("Captcha", `Warm-up ${target} for ${account.label} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    // Scoped to this session, so it never touches the app's own windows.
    ses.protocol.handle("https", async request => {
        const url = new URL(request.url);
        if (url.hostname === "discord.com" && url.pathname === "/nitor-captcha") {
            return new Response(html, {
                headers: { "Content-Type": "text/html; charset=utf-8" },
            });
        }

        // ses.fetch, not net.fetch: net.fetch issues from the default session,
        // which would strand hCaptcha's own calls outside this partition and
        // lose the cookies its challenge flow depends on. bypass stops the
        // forwarded request from re-entering this handler.
        try {
            const response = await ses.fetch(request, { bypassCustomProtocolHandlers: true });
            if (request.method !== "GET" || !response.ok) {
                log.info("CaptchaNet", `${request.method} ${url.hostname}${url.pathname} -> ${response.status}`);
            }
            return response;
        } catch (err) {
            log.error("CaptchaNet", `${request.method} ${url.hostname}${url.pathname} FAILED: ${err instanceof Error ? err.message : String(err)}`);
            throw err;
        }
    });

    return new Promise<CaptchaSolution>(resolve => {
        let settled = false;
        let win: BrowserWindow | null = null;
        // Set when hCaptcha puts up a visual challenge (open-callback). That is
        // the real "this session is distrusted" signal; a plain timeout or a
        // network blip is not, and must not count toward the flag streak.
        let visualShown = false;

        function finish(result: CaptchaSolution) {
            if (settled) return;
            settled = true;

            clearInterval(abortWatch);
            clearTimeout(timer);
            ses.protocol.unhandle("https");
            ses.webRequest.onBeforeSendHeaders(null);
            void relay?.close();

            // Flag-streak bookkeeping. A clean solve clears the streak. Only a
            // failure that followed a visual challenge counts as a flag: other
            // failures (timeout with no challenge, window closed, network) say
            // nothing about whether the partition is burnt.
            if (result.ok) {
                flagStreak.delete(account.id);
            } else if (visualShown) {
                flagStreak.set(account.id, (flagStreak.get(account.id) ?? 0) + 1);
            }

            if (win && !win.isDestroyed()) win.close();
            resolve(result);
        }

        const abortWatch = setInterval(() => {
            if (isAborted()) finish({ ok: false, error: "Captcha solve abandoned, run stopped" });
        }, 250);

        const timer = setTimeout(() => {
            finish({ ok: false, error: `Browser captcha timed out after ${SOLVE_TIMEOUT_MS / 1000}s` });
        }, SOLVE_TIMEOUT_MS);

        try {
            win = new BrowserWindow({
                width: 400,
                height: 580,
                show: false,
                title: "Nitor — Solve Captcha",
                autoHideMenuBar: true,
                resizable: false,
                webPreferences: {
                    partition,
                    contextIsolation: true,
                    sandbox: true,
                    nodeIntegration: false,
                },
            });

            // console.log is the bridge out of the page: a sandboxed window with
            // no preload has no other channel, and the page is ours.
            win.webContents.on("console-message", (_event, _level, message) => {
                if (message.startsWith("NITOR:SOLVED:")) {
                    const token = message.slice("NITOR:SOLVED:".length);
                    if (token) {
                        // hCaptcha reports a solve through both the render
                        // callback and the execute promise, so this guards the
                        // log; finish() already ignores the second call.
                        if (!settled) log.info("Captcha", "Built-in solver produced a token");
                        finish({ ok: true, token, rqtoken: challenge.rqtoken });
                    }
                } else if (message === "NITOR:SHOW") {
                    log.info("Captcha", "hCaptcha put up a visual challenge, opening the window");
                    visualShown = true;
                    if (win && !win.isDestroyed()) {
                        win.show();
                        win.focus();
                    }
                } else if (message.startsWith("NITOR:FAILED:")) {
                    const error = message.slice("NITOR:FAILED:".length) || "hCaptcha error";
                    log.warn("Captcha", `Built-in solver failed: ${error}`);
                    finish({ ok: false, error });
                } else {
                    log.info("CaptchaPage", message.slice(0, 300));
                }
            });

            win.webContents.on("did-fail-load", (_event, code, description, validatedURL) => {
                log.error("CaptchaPage", `did-fail-load ${code} ${description} ${validatedURL}`);
            });

            win.on("closed", () => {
                finish({ ok: false, error: "Captcha window was closed" });
            });

            win.loadURL("https://discord.com/nitor-captcha").catch(err => {
                finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
            });
        } catch (err) {
            finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
    });
}
