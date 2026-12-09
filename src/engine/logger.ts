import { appendFileSync } from "fs";

import { EventEmitter } from "events";

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const CYAN = "\x1b[36m";
const MAGENTA = "\x1b[35m";
const BOLD = "\x1b[1m";

export type LogLevel = "info" | "success" | "warn" | "error" | "claim";

export interface LogEntry {
    id: number;
    at: number;
    level: LogLevel;
    tag: string;
    msg: string;
}

/** Emits `entry` (LogEntry) for every log line, so a GUI can render the same stream the console gets. */
export const logBus = new EventEmitter();

// The GUI keeps its own scrollback, but a crash dump is only useful if the
// lines that led to it survived, so a bounded tail is kept here too.
const TAIL_LIMIT = 2000;
const tail: LogEntry[] = [];

let consoleEnabled = true;
let nextId = 1;

// The GUI scrollback dies with the window, so a failure that happened in a
// closed session is otherwise unreadable. Set by the main process, which is the
// only part that knows where userData lives.
let logFile: string | null = null;

export function setLogFile(path: string | null) {
    logFile = path;
}

/** Off in the packaged GUI, where there is no terminal to write ANSI into. */
export function setConsoleOutput(enabled: boolean) {
    consoleEnabled = enabled;
}

export function getTail(): LogEntry[] {
    return tail.slice();
}

function emit(level: LogLevel, tag: string, msg: string) {
    const entry: LogEntry = { id: nextId++, at: Date.now(), level, tag, msg };

    tail.push(entry);
    if (tail.length > TAIL_LIMIT) tail.splice(0, tail.length - TAIL_LIMIT);

    if (logFile) {
        try {
            appendFileSync(logFile, `${new Date(entry.at).toISOString()} [${level}] [${tag}] ${msg}\n`, "utf-8");
        } catch {
            // A locked or full disk must not take the run down with it.
        }
    }

    logBus.emit("entry", entry);
}

function ts() {
    return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

export function info(tag: string, msg: string) {
    emit("info", tag, msg);
    if (consoleEnabled) console.log(`${DIM}${ts()}${RESET} ${CYAN}[${tag}]${RESET} ${msg}`);
}

export function success(tag: string, msg: string) {
    emit("success", tag, msg);
    if (consoleEnabled) console.log(`${DIM}${ts()}${RESET} ${GREEN}${BOLD}[${tag}]${RESET} ${GREEN}${msg}${RESET}`);
}

export function warn(tag: string, msg: string) {
    emit("warn", tag, msg);
    if (consoleEnabled) console.log(`${DIM}${ts()}${RESET} ${YELLOW}[${tag}]${RESET} ${YELLOW}${msg}${RESET}`);
}

export function error(tag: string, msg: string) {
    emit("error", tag, msg);
    if (consoleEnabled) console.error(`${DIM}${ts()}${RESET} ${RED}[${tag}]${RESET} ${RED}${msg}${RESET}`);
}

export function claim(tag: string, msg: string) {
    emit("claim", tag, msg);
    if (consoleEnabled) console.log(`${DIM}${ts()}${RESET} ${MAGENTA}${BOLD}[${tag}]${RESET} ${MAGENTA}${msg}${RESET}`);
}
