<div align="center">

<img src="assets/logo.png" width="104" alt="Nitor" />

# Nitor

**A multi-account Discord gateway research toolkit with a real desktop control panel.**

Gateway-driven event detection, separate claim accounts, per-account proxies, captcha
solving and a live dashboard — all in one Electron app.

<br />

[![License: MIT](https://img.shields.io/badge/License-MIT-3da639?style=for-the-badge)](LICENSE)

[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078d4?style=flat-square&logo=windows&logoColor=white)](#build-it-yourself)
[![Electron](https://img.shields.io/badge/Electron-33-47848f?style=flat-square&logo=electron&logoColor=white)](https://electronjs.org)
[![React](https://img.shields.io/badge/React-18-61dafb?style=flat-square&logo=react&logoColor=black)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://typescriptlang.org)
[![Open Source](https://img.shields.io/badge/Open%20Source-Yes-3ecf8e?style=flat-square&logo=opensourceinitiative&logoColor=white)](#license)

</div>

> [!WARNING]
> **Research / educational project.** Automating interactions with a user account can
> conflict with the Discord Terms of Service, and accounts that do so may be terminated.
> Nitor exists to document how gateway event propagation, rate limiting and captcha gating
> actually work in a modern client. Run it against your own accounts, at your own risk,
> or do not run it at all.

---

## What it looks like

<div align="center">

![Nitor dashboard](assets/dashboard.png)

<sub>Live dashboard — counters, per-detector gateway state and the event feed as it happens.</sub>

</div>

<table>
<tr>
<td width="50%"><img src="assets/accounts.png" alt="Accounts view" /><br /><sub><b>Accounts</b> — detectors watch, redeemers claim, each with its own proxy.</sub></td>
<td width="50%"><img src="assets/discover.png" alt="Discover view" /><br /><sub><b>Discover</b> — send detectors into busy servers and clear onboarding gates.</sub></td>
</tr>
</table>

---

## Why it is built this way

Most single-account setups put watching and claiming on the same account, so one ban ends
the whole configuration and a single rate-limit costs you the claim.

Nitor splits the two jobs into independent pools.

```
                ┌──────────────┐
  Discord  ───► │  Detectors   │  N gateway sockets, invisible presence,
   gateway      │  (watch)     │  one proxy each — they only read
                └──────┬───────┘
                       │  gift code
                       ▼
                ┌──────────────┐
                │    Queue     │  dedupe, size cap, min delay between claims
                └──────┬───────┘
                       ▼
                ┌──────────────┐
  Discord  ◄─── │  Redeemers   │  separate accounts, separate proxies —
    HTTP        │  (claim)     │  they only write
                └──────────────┘
```

Detectors never redeem, so the accounts exposed to the risky endpoint are not the accounts
sitting in a large number of servers. Lose a redeemer and detection keeps running.

---

## Features

| | |
| --- | --- |
| **Split roles** | Detector accounts watch via the gateway. Redeemer accounts claim over HTTP. Independent pools, independent failure. |
| **Multi-account** | Any number of accounts on either side. Each one is a separate socket with its own state readout. |
| **Per-account proxies** | HTTP or SOCKS per account, applied to the gateway, the REST calls and the captcha window alike. |
| **Encrypted at rest** | Tokens go through Electron `safeStorage`, so the config on disk is not a plaintext dump. |
| **No polling** | Subscribes to `MESSAGE_CREATE` on the gateway. Codes arrive the moment Discord emits them. |
| **Discover** | Joins high-member servers, answers onboarding and clears keyword verify gates, with a dry-run mode. |
| **Captcha solving** | Built-in solver with no API key, or bring CapSolver / 2Captcha / Anti-Captcha / CapMonster. |
| **Filters** | Allow and block lists for servers, channels and posters. Blocklist always wins; empty means allow all. |
| **Verify before redeem** | Optionally resolve the code first and skip gifts that are invalid or already claimed. |
| **Queue control** | `redeemDelayMs` floor between claims, `maxQueueSize` cap so a spam wave cannot pile up. |
| **Webhooks** | An embed per attempt, plus a forward-only mode that reports codes without claiming them. |
| **Fingerprint** | Configurable presence and client build number, so detectors look like a real client. |
| **Live dashboard** | Counters, uptime, gateway state per detector and a rolling event feed. |
| **Full log view** | Everything the engine reports, tagged and levelled, with a 3000-line tail. |
| **Tray and alerts** | Keeps running in the tray, with a desktop notification and a synthesised chime on a successful attempt. |

---

## Build it yourself

No prebuilt binary is published — compile it and you can read every line you run.

**Requirements:** [Node.js](https://nodejs.org) 22+, [pnpm](https://pnpm.io), [Git](https://git-scm.com)

```bash
git clone https://github.com/VladDerKing/Nitor
cd Nitor
pnpm install
```

| Command | What it does |
| --- | --- |
| `pnpm dev` | Run in development with hot reload |
| `pnpm typecheck` | Typecheck main, preload and renderer |
| `pnpm build` | Generate the icon and bundle to `out/` |
| `pnpm dist` | Windows installer **and** portable `.exe` into `release/` |
| `pnpm dist:portable` | Portable `.exe` only |
| `pnpm start` | Headless CLI engine, no window |

Then open **Accounts**, paste a token, hit the validate button, and start.

---

## Configuration

Everything is editable inside the window. `config.example.json` shows the same shape for
anyone driving the headless CLI.

| Key | Default | What it does |
| --- | --- | --- |
| `detectors[]` | empty | Accounts that watch. `{ token, label, proxy }` |
| `redeemers[]` | empty | Accounts that claim. Same shape |
| `verifyBeforeRedeem` | `false` | Resolve the code first, skip dead gifts. One extra request |
| `redeemDelayMs` | `1000` | Minimum ms between two claims. First claim is always immediate |
| `maxQueueSize` | `25` | Codes allowed to wait. Extras are dropped, not queued |
| `presence` | `invisible` | Gateway presence the detectors report |
| `clientBuildNumber` | current | Build number sent in the identify payload |
| `webhook` | empty | Discord webhook, one embed per attempt |
| `forwardWebhook` | empty | Report codes to a webhook |
| `forwardOnly` | `false` | Report and never claim — detection only |
| `filters.*` | empty | Allow/block IDs for guilds, channels and users |
| `join.*` | — | Discover behaviour: join cap, delays, member floor, verify keywords |
| `captcha.provider` | `auto` | `auto` (chains built-in, NopeCHA, harvester, paid fallback), `nitor`, `nopecha`, `harvester`, `capsolver`, `2captcha`, `anticaptcha`, `capmonster` |
| `captcha.nopechaKey` | empty | NopeCHA key (free tier available). Used by the nopecha provider and by auto |
| `captcha.extensionPath` | empty | Path to an unpacked captcha-solver extension (hektCaptcha, NopeCHA, etc.) loaded into the solver window. Solves in-place with no API key. Unpacked folder only, not `.crx` |
| `captcha.paidFallback` | `""` | In auto mode only: fall through to this paid provider if the free layers fail. Blank means never pay |

---

## Project layout

```
src/
├── engine/     Headless core — gateway, resolver, redeemer, joiner, proxy, captcha
├── main/       Electron main: windows, tray, IPC, encrypted store, captcha browser
├── preload/    contextBridge surface, the only channel the UI can reach
└── renderer/   React control panel — views, components, design tokens
```

The engine has no Electron import anywhere, which is why `pnpm start` can run it as a plain
CLI. The UI talks to it only through `preload`.

---

## License

Released under the **MIT License** — see [LICENSE](LICENSE). Free to read, build, fork,
modify and redistribute, including commercially. No warranty of any kind; you carry the
consequences of running it.

---

## Disclaimer

Discord is a trademark of Discord Inc. and is referenced descriptively only. This project
is not affiliated with, endorsed by or connected to Discord Inc. Automating interactions
with a user account violates the Discord Terms of Service. This repository is published
for education and research. The authors are not responsible for terminated accounts or any
other outcome of running it.

<!--
Topics / keywords:
electron, electron-app, electron-vite, react, typescript, desktop-app, windows,
discord-gateway, websocket, proxy-support, captcha-solver, reverse-engineering,
educational, open-source, research, mit
-->