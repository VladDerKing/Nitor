import { dirname, resolve } from "path";

import { loadConfig } from "./config.js";
import { refreshFingerprint } from "./discord.js";
import { addJoined, getJoined, initJoinedStore } from "./joinedStore.js";
import { GuildJoiner } from "./joiner.js";
import * as log from "./logger.js";
import { createSessions } from "./session.js";
import { GiftEngine } from "./engine.js";

const BANNER = `
\x1b[35m\x1b[1m  ╔═══════════════════════════════╗
  ║        N I T O R  v1.0       ║
  ║    Nitor Engine    ║
  ╚═══════════════════════════════╝\x1b[0m
`;

console.log(BANNER);

function configDir() {
    const arg = process.argv[2];
    if (!arg) return process.cwd();

    const path = resolve(process.cwd(), arg);
    return path.toLowerCase().endsWith(".json") ? dirname(path) : path;
}

const dir = configDir();
const config = loadConfig(dir);

initJoinedStore(dir);

let shuttingDown = false;
const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;

    log.info("Nitor", "Shutting down...");
    engine?.stop();
    joiner?.stop();
    process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

let engine: GiftEngine | null = null;
let joiner: GuildJoiner | null = null;

const wantsJoin = process.argv.includes("--join");
const wantsDryRun = process.argv.includes("--dry-run");

async function main() {
    log.info("Nitor", "Refreshing client fingerprint...");
    const { buildNumber } = await refreshFingerprint();
    if (buildNumber) {
        config.clientBuildNumber = buildNumber;
        log.info("Nitor", `Build number: ${buildNumber}`);
    }

    if (wantsJoin) {
        await runJoiner();
        if (!shuttingDown) {
            log.info("Nitor", "Joiner finished, starting engine");
        }
    }

    if (!shuttingDown) {
        engine = new GiftEngine(config);

        engine.on("claim", (event: any) => {
            if (event.result === "claimed") {
                log.success("Engine", `Claimed ${event.code} via ${event.redeemerLabel} (${event.elapsedMs}ms)`);
            }
        });

        engine.start();
    }
}

async function runJoiner() {
    const sessions = createSessions(config.detectors, config.clientBuildNumber);
    for (const error of sessions.errors) log.error("Nitor", error);

    if (sessions.sessions.length === 0) {
        log.error("Nitor", "No valid detector sessions for joining");
        return;
    }

    joiner = new GuildJoiner(
        sessions.sessions,
        config.join,
        config.captcha,
        config.presence,
        { getJoined, addJoined },
    );

    joiner.on("progress", (progress: any) => {
        if (progress.accountLabel) {
            log.info("Joiner", `${progress.accountLabel}: ${progress.joined} joined, ${progress.failed} failed`);
        }
    });

    joiner.on("join", (event: any) => {
        const icon = event.outcome === "joined" ? "+" : event.outcome === "would-join" ? "~" : "x";
        log.info("Joiner", `[${icon}] ${event.guildName} (${event.memberCount} members)`);
    });

    await joiner.run(wantsDryRun);

    for (const session of sessions.sessions) void session.destroy();
    joiner = null;
}

void main().catch(err => {
    log.error("Nitor", `Fatal: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
});
