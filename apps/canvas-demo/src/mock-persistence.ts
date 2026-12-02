import localforage from "localforage";
import type { CanvasMockPersistence, CanvasMockPersistenceSnapshot } from "@infinite-canvas/core/mock";

const store = localforage.createInstance({ name: "infinite-canvas-demo", storeName: "canvas-projects" });
const STATE_KEY = "workspace";

export const canvasDemoPersistence: CanvasMockPersistence = {
    load() { return store.getItem<CanvasMockPersistenceSnapshot>(STATE_KEY); },
    async save(snapshot) { await store.setItem(STATE_KEY, snapshot); },
};
