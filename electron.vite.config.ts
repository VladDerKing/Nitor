import { resolve } from "path";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

export default defineConfig({
    main: {
        // Keeps `ws` (and its optional native helpers) as a real require at
        // runtime instead of inlining it into the main bundle.
        //
        // https-proxy-agent is the exception: it is ESM-only, and the main
        // bundle is CJS, so leaving it external makes it a require() of an ES
        // module and the app dies on load. Bundling it lets Rollup convert it.
        plugins: [externalizeDepsPlugin({ exclude: ["https-proxy-agent"] })],
        build: {
            rollupOptions: {
                input: { index: resolve(__dirname, "src/main/index.ts") },
            },
        },
    },
    preload: {
        plugins: [externalizeDepsPlugin()],
        build: {
            rollupOptions: {
                input: { index: resolve(__dirname, "src/preload/index.ts") },
            },
        },
    },
    renderer: {
        root: resolve(__dirname, "src/renderer"),
        plugins: [react()],
        build: {
            rollupOptions: {
                input: resolve(__dirname, "src/renderer/index.html"),
            },
        },
    },
});
