import react from "@vitejs/plugin-react";
import { createReadStream, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { createDocumentAiGateway } from "./server/document-ai-gateway";
import { createDesignAssistantGateway } from "./server/design-assistant-gateway";
import { createRoomDetectionGateway } from "./server/room-detection-gateway";
import { createFurnitureCatalogGateway } from "./server/furniture-catalog-gateway";
import { createCadConversionGateway } from "./server/cad-conversion-gateway";

const moduleRoot = fileURLToPath(new URL("../..", import.meta.url));
const appRoot = fileURLToPath(new URL(".", import.meta.url));
const cadViewerDist = dirname(createRequire(import.meta.url).resolve("@mlightcad/cad-simple-viewer"));
const unusedCadPlugin = /^@mlightcad\/cad-(agent|script|llm|paddleocr|html|onedrive|google-drive)-plugin\/(register|style\.css)$/;
const disabledCadModule = "throw new Error('Optional CAD plugin is disabled');";

function cadTextWorker(): Plugin {
    const name = "assets/mtext-renderer-worker.js";
    const source = resolve(cadViewerDist, "mtext-renderer-worker.js");
    return {
        name: "canvas-cad-text-worker",
        configureServer(server) {
            server.middlewares.use(`/${name}`, (_request, response) => {
                response.setHeader("Content-Type", "text/javascript");
                createReadStream(source).on("error", () => response.destroy()).pipe(response);
            });
        },
        generateBundle() {
            this.emitFile({ type: "asset", fileName: name, source: readFileSync(source) });
        },
    };
}

function cadOptionalPlugins(): Plugin {
    return {
        name: "canvas-cad-optional-plugins",
        enforce: "pre",
        resolveId(id) {
            if (unusedCadPlugin.test(id)) return "\0canvas-cad-disabled-plugin";
        },
        load(id) {
            if (id === "\0canvas-cad-disabled-plugin") return disabledCadModule;
        },
    };
}

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, moduleRoot, "");
    const imageGatewayEnv = loadEnv(mode, resolve(moduleRoot, "services/image-gateway"), "");
    const furnitureAssetDirectory = env.FURNITURE_ASSET_DIR?.trim() || "";
    const aiBaseUrl = env.AI_BASE_URL || imageGatewayEnv.AI_BASE_URL || imageGatewayEnv.IMAGE_API_BASE_URL || "https://codex2api.com";
    const aiApiKey = env.CODEX2API_API_KEY || env.AI_API_KEY || imageGatewayEnv.CODEX2API_API_KEY || imageGatewayEnv.AI_API_KEY || imageGatewayEnv.IMAGE_API_KEY || "";
    const aiModel = env.AI_VISION_MODEL || env.AI_MODEL || imageGatewayEnv.AI_VISION_MODEL || imageGatewayEnv.AI_MODEL || "gpt-6.1-sol";
    const analysisTimeoutMs = Number(env.AI_ANALYSIS_TIMEOUT_MS || imageGatewayEnv.AI_ANALYSIS_TIMEOUT_MS);
    return {
    envDir: moduleRoot,
    build: { rollupOptions: { input: { canvas: resolve(appRoot, "index.html"), cad: resolve(appRoot, "cad.html") } } },
    plugins: [react(), cadTextWorker(), cadOptionalPlugins(), createCadConversionGateway({
        converter: env.ODA_FILE_CONVERTER?.trim() || "",
        python: env.CANVAS_CAD_PYTHON?.trim() || "python",
        mergeScript: fileURLToPath(new URL("./server/merge-cad-layout.py", import.meta.url)),
    }), createFurnitureCatalogGateway(furnitureAssetDirectory), createDocumentAiGateway({
        baseUrl: aiBaseUrl,
        apiKey: aiApiKey,
        model: aiModel,
        timeoutMs: Number.isFinite(analysisTimeoutMs) && analysisTimeoutMs >= 10000 && analysisTimeoutMs <= 600000 ? analysisTimeoutMs : 90000,
    }), createDesignAssistantGateway({
        baseUrl: aiBaseUrl,
        apiKey: aiApiKey,
        model: aiModel,
        timeoutMs: Number.isFinite(analysisTimeoutMs) && analysisTimeoutMs >= 10000 && analysisTimeoutMs <= 600000 ? analysisTimeoutMs : 90000,
    }), createRoomDetectionGateway({
        baseUrl: aiBaseUrl,
        apiKey: aiApiKey,
        model: aiModel,
        timeoutMs: Number.isFinite(analysisTimeoutMs) && analysisTimeoutMs >= 10000 && analysisTimeoutMs <= 600000 ? analysisTimeoutMs : 90000,
    })],
    server: { fs: { allow: [moduleRoot, resolve(moduleRoot, "packages/canvas")] } },
    optimizeDeps: {
        esbuildOptions: { plugins: [{
            name: "canvas-cad-optional-plugins",
            setup(build) {
                build.onResolve({ filter: unusedCadPlugin }, () => ({ path: "disabled", namespace: "canvas-cad-plugin" }));
                build.onLoad({ filter: /^disabled$/, namespace: "canvas-cad-plugin" }, () => ({ contents: disabledCadModule, loader: "js" }));
            },
        }] },
    },
    resolve: {
        // The package's development export points to source files omitted from npm.
        alias: { "@mlightcad/cad-simple-viewer/file-open-panel": resolve(cadViewerDist, "cad-simple-viewer-file-open-panel.js") },
        dedupe: ["react", "react-dom", "antd", "zustand", "i18next", "react-i18next", "@tanstack/react-query"],
    },
    };
});
