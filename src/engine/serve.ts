import { dirname, resolve } from "path";

import { loadConfig } from "./config.js";
import * as log from "./logger.js";
import { startServer, stopServer } from "./server.js";

const BANNER = `
\x1b[35m\x1b[1m  ╔═══════════════════════════════╗
  ║      N I T O R  v1.0        ║
  ║      VPS Service Mode       ║
  ╚═══════════════════════════════╝\x1b[0m
`;

console.log(BANNER);

function configDir() {
    const arg = process.argv[2];
    if (!arg) return process.cwd();

    const path = resolve(process.cwd(), arg);
    return path.toLowerCase().endsWith(".json") ? dirname(path) : path;
}

function envOrDefault(key: string, fallback: string): string {
    return process.env[key]?.trim() || fallback;
}

const port = Number(envOrDefault("NITOR_PORT", "3847"));
const host = envOrDefault("NITOR_HOST", "127.0.0.1");
const token = envOrDefault("NITOR_API_TOKEN", "");

if (!token) {
    log.warn("Server", "No NITOR_API_TOKEN set. The API is open to anyone who can reach it.");
}

const storeBase = envOrDefault("NITOR_STORE_URL", "").replace(/\/+$/, "");
const storeSecret = envOrDefault("NITOR_STORE_SECRET", "");
const syncIntervalMs = Number(envOrDefault("NITOR_SYNC_INTERVAL_MS", "15000"));

if (storeBase && !storeSecret) {
    log.error("Server", "NITOR_STORE_URL is set but NITOR_STORE_SECRET is not. The store would refuse every pull.");
    process.exit(1);
}

const sync = storeBase && storeSecret ? { base: storeBase, secret: storeSecret } : undefined;
if (!sync) {
    log.warn("Server", "No NITOR_STORE_URL set. The queue is managed over this API only.");
}

// The store supplies the redeemers when sync is on, so config.json carrying
// none of its own is the normal case and must not refuse the boot.
const dir = configDir();
const config = loadConfig(dir, { redeemersFromQueue: Boolean(sync) });

void startServer({ config, port, host, token, dataDir: dir, sync, syncIntervalMs }).catch(err => {
    log.error("Server", `Fatal: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
});

let shuttingDown = false;
const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("Server", "Shutting down...");
    stopServer();
    process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
