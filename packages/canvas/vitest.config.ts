import { defineConfig } from "vitest/config";

export default defineConfig({
    // Demo sources and core tests must share the same mocked storage module.
    resolve: { dedupe: ["localforage"] },
    test: {
        environment: "node",
        setupFiles: ["./tests/setup.ts"],
    },
});
