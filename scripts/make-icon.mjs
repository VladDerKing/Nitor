/**
 * Renders resources/icon.png without an image library, so the repo carries no
 * binary asset. electron-builder converts this PNG into the Windows .ico.
 *
 *   node scripts/make-icon.mjs [size]
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SIZE = Math.max(64, Number(process.argv[2]) || 512);
const SAMPLES = 4;
const CORNER = 0.235;

const BG_FROM = [0x93, 0x78, 0xff];
const BG_TO = [0x4f, 0x31, 0xcc];
const BOLT = [0xff, 0xff, 0xff];

// Lightning bolt, in unit coordinates with y pointing down.
const BOLT_PATH = [
    [0.60, 0.10],
    [0.30, 0.55],
    [0.47, 0.55],
    [0.40, 0.90],
    [0.70, 0.45],
    [0.53, 0.45],
];

const CRC_TABLE = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c;
    }
    return table;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length, 0);

    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body), 0);

    return Buffer.concat([head, body, tail]);
}

/** Signed distance to a rounded box centred on the origin. Negative is inside. */
function roundedBoxDistance(x, y, half, radius) {
    const qx = Math.abs(x) - (half - radius);
    const qy = Math.abs(y) - (half - radius);
    const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
    return outside + Math.min(Math.max(qx, qy), 0) - radius;
}

function insidePolygon(x, y, path) {
    let inside = false;

    for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
        const [xi, yi] = path[i];
        const [xj, yj] = path[j];

        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
            inside = !inside;
        }
    }

    return inside;
}

function render(size) {
    const pixels = Buffer.alloc(size * size * 4);
    const step = 1 / (SAMPLES + 1);

    for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
            let bgHits = 0;
            let boltHits = 0;

            for (let sy = 1; sy <= SAMPLES; sy++) {
                for (let sx = 1; sx <= SAMPLES; sx++) {
                    const u = (px + sx * step) / size;
                    const v = (py + sy * step) / size;

                    if (roundedBoxDistance(u - 0.5, v - 0.5, 0.5, CORNER) <= 0) bgHits++;
                    if (insidePolygon(u, v, BOLT_PATH)) boltHits++;
                }
            }

            const total = SAMPLES * SAMPLES;
            const bgAlpha = bgHits / total;
            if (bgAlpha === 0) continue;

            // Diagonal ramp, so the mark catches light from the top left.
            const ramp = Math.min(1, Math.max(0, (px / size + py / size) / 2));
            const base = [0, 1, 2].map(i => Math.round(BG_FROM[i] + (BG_TO[i] - BG_FROM[i]) * ramp));

            const boltAlpha = Math.min(boltHits / total, bgAlpha);
            const mixed = [0, 1, 2].map(i =>
                Math.round(base[i] * (1 - boltAlpha) + BOLT[i] * boltAlpha));

            const at = (py * size + px) * 4;
            pixels[at] = mixed[0];
            pixels[at + 1] = mixed[1];
            pixels[at + 2] = mixed[2];
            pixels[at + 3] = Math.round(bgAlpha * 255);
        }
    }

    return pixels;
}

function encodePng(size, pixels) {
    const stride = size * 4;
    const raw = Buffer.alloc((stride + 1) * size);

    for (let y = 0; y < size; y++) {
        raw[y * (stride + 1)] = 0; // filter: none
        pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA

    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", ihdr),
        chunk("IDAT", deflateSync(raw, { level: 9 })),
        chunk("IEND", Buffer.alloc(0)),
    ]);
}

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, "../resources/icon.png");

mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, encodePng(SIZE, render(SIZE)));

console.log(`Wrote ${target} (${SIZE}x${SIZE})`);
