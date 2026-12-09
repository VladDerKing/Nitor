import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { app } from "electron";

import * as log from "../engine/logger.js";

/**
 * Which servers each account has already been sent to, keyed by the account's
 * own Discord user id rather than the config row id, so relabelling a row or
 * moving a token between rows never makes an account rejoin what it already has.
 */
type JoinedMap = Record<string, string[]>;

let cache: JoinedMap | null = null;

function storePath() {
    return join(app.getPath("userData"), "nitor.joined.json");
}

function read(): JoinedMap {
    if (cache) return cache;

    const path = storePath();
    if (!existsSync(path)) {
        cache = {};
        return cache;
    }

    try {
        const raw = JSON.parse(readFileSync(path, "utf-8"));
        const map: JoinedMap = {};

        for (const [userId, guildIds] of Object.entries(raw ?? {})) {
            if (!/^\d+$/.test(userId) || !Array.isArray(guildIds)) continue;
            map[userId] = guildIds.map(String).filter(id => /^\d+$/.test(id));
        }

        cache = map;
    } catch (err) {
        log.error("Joined", `Could not read join history: ${err instanceof Error ? err.message : String(err)}`);
        cache = {};
    }

    return cache;
}

function write(map: JoinedMap) {
    const path = storePath();
    mkdirSync(dirname(path), { recursive: true });

    const temp = `${path}.tmp`;
    writeFileSync(temp, JSON.stringify(map, null, 2), "utf-8");
    renameSync(temp, path);
}

export function getJoined(userId: string): Set<string> {
    return new Set(read()[userId] ?? []);
}

export function addJoined(userId: string, guildId: string) {
    const map = read();
    const seen = map[userId] ?? [];
    if (seen.includes(guildId)) return;

    map[userId] = [...seen, guildId];
    write(map);
}

export function clearJoined(userId: string) {
    const map = read();
    if (!(userId in map)) return;

    delete map[userId];
    write(map);
}

export function countJoined(userId: string): number {
    return read()[userId]?.length ?? 0;
}
