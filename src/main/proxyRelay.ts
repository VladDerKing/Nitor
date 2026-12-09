import { createServer, request as httpRequest, type Server } from "http";
import { connect as netConnect, type Socket } from "net";

import * as log from "../engine/logger.js";
import { proxyCredentials, type ParsedProxy } from "../engine/proxy.js";

/**
 * A localhost CONNECT proxy that forwards to an upstream proxy and adds the
 * credentials itself.
 *
 * Chromium cannot be handed proxy credentials for this case: it ignores any
 * embedded in setProxy rules, and Electron's app `login` event only fires for
 * renderer-initiated requests, so the solver's own subresource fetches come
 * back as plain 407s instead. Pointing the session at an unauthenticated
 * localhost relay sidesteps both, and leaves Chromium owning the cookie jar
 * and TLS that hCaptcha's challenge flow depends on.
 *
 * Bound to 127.0.0.1 and alive only for the duration of one solve.
 */
export interface ProxyRelay {
    port: number;
    close(): Promise<void>;
}

function authHeaderFor(proxy: ParsedProxy): string | null {
    const creds = proxyCredentials(proxy);
    if (!creds) return null;

    const encoded = Buffer.from(`${creds.username}:${creds.password}`).toString("base64");
    return `Basic ${encoded}`;
}

export function startProxyRelay(proxy: ParsedProxy): Promise<ProxyRelay> {
    const upstream = new URL(proxy.url);
    const upstreamHost = upstream.hostname;
    const upstreamPort = Number(upstream.port);
    const auth = authHeaderFor(proxy);

    const server: Server = createServer();

    // Everything hCaptcha loads is https, so CONNECT carries the real traffic.
    server.on("connect", (req, clientSocket: Socket, head: Buffer) => {
        const target = req.url ?? "";
        const hop = netConnect(upstreamPort, upstreamHost, () => {
            let message = `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n`;
            if (auth) message += `Proxy-Authorization: ${auth}\r\n`;
            message += "\r\n";
            hop.write(message);
        });

        let banner = "";
        let open = false;

        const onBanner = (chunk: Buffer) => {
            if (open) return;

            banner += chunk.toString("latin1");
            const end = banner.indexOf("\r\n\r\n");
            if (end === -1) return;

            const status = Number(banner.slice(0, banner.indexOf("\r\n")).split(" ")[1]);
            hop.removeListener("data", onBanner);

            if (status !== 200) {
                log.warn("ProxyRelay", `Upstream refused CONNECT ${target}: HTTP ${status}`);
                clientSocket.end(`HTTP/1.1 ${status} Proxy Error\r\n\r\n`);
                hop.destroy();
                return;
            }

            open = true;
            clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");

            // Anything the upstream sent past its own header belongs to the tunnel.
            const spill = banner.slice(end + 4);
            if (spill) clientSocket.write(Buffer.from(spill, "latin1"));
            if (head?.length) hop.write(head);

            hop.pipe(clientSocket);
            clientSocket.pipe(hop);
        };

        hop.on("data", onBanner);
        hop.on("error", err => {
            log.warn("ProxyRelay", `Upstream error for ${target}: ${err.message}`);
            clientSocket.destroy();
        });
        clientSocket.on("error", () => hop.destroy());
    });

    // Plain http is rare here (revocation checks and the like) but must not hang.
    server.on("request", (req, res) => {
        const forwarded = httpRequest(
            {
                host: upstreamHost,
                port: upstreamPort,
                method: req.method,
                path: req.url,
                headers: auth ? { ...req.headers, "proxy-authorization": auth } : req.headers,
            },
            upstreamRes => {
                res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
                upstreamRes.pipe(res);
            },
        );

        forwarded.on("error", () => {
            if (!res.headersSent) res.writeHead(502);
            res.end();
        });

        req.pipe(forwarded);
    });

    return new Promise<ProxyRelay>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (typeof address === "string" || address === null) {
                reject(new Error("Relay did not get a port"));
                return;
            }

            resolve({
                port: address.port,
                close: () => new Promise<void>(done => server.close(() => done())),
            });
        });
    });
}
