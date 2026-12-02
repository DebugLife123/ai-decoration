import { expect, test } from "vitest";
import { birdseyeInputKey, currentCandidate, removeInteriorCandidate, roomInputKey, type InteriorCandidate } from "../../../apps/canvas-demo/src/interior-candidates";
import type { InteriorWorkflowRoom, InteriorWorkflowState } from "../../../apps/canvas-demo/src/interior-workflow-persistence";
import { interiorAssetUsage } from "../../../apps/canvas-demo/src/interior-asset-references";

const room: InteriorWorkflowRoom = { id: "room", name: "客厅", type: "客厅", brief: "木地板", referenceAssetIds: ["chair"], location: { floorPlanId: "floor", origin: "manual", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] } };
const candidate: InteriorCandidate = { assetId: "result", inputKey: "key", prompt: "设计", model: "model", sourceAssetIds: ["floor"] };

test("new candidates never become adopted without an explicit selection", () => {
    const candidates = [candidate, { ...candidate, assetId: "new-result" }];
    const available = new Set(["floor", "result", "new-result"]);
    expect(currentCandidate(candidates, undefined, "key", available)).toBeUndefined();
    expect(currentCandidate(candidates, "result", "key", available)?.assetId).toBe("result");
});

test("changed inputs or missing source/output assets invalidate adoption", () => {
    expect(currentCandidate([candidate], "result", "changed", new Set(["floor", "result"]))).toBeUndefined();
    expect(currentCandidate([candidate], "result", "key", new Set(["result"]))).toBeUndefined();
    expect(currentCandidate([candidate], "result", "key", new Set(["floor"]))).toBeUndefined();
});

test("room design has no birdseye prerequisite and tracks optional style sketch and room inputs", () => {
    const key = roomInputKey("floor", "木色", undefined, room);
    expect(roomInputKey("floor", "木色", "style-sketch", room)).not.toBe(key);
    expect(roomInputKey("floor", "木色", undefined, { ...room, referenceAssetIds: ["table"] })).not.toBe(key);
    expect(roomInputKey("floor", "木色", undefined, { ...room, brief: "石材地面" })).not.toBe(key);
    expect(roomInputKey("floor", "木色", undefined, { ...room, location: undefined })).not.toBe(key);
    expect(birdseyeInputKey("floor", "木色")).toBe(JSON.stringify(["floor", "木色"]));
});

test("removing a candidate does not rewrite snapshots or silently remove adoption", () => {
    const state: InteriorWorkflowState = { stage: 3, floorPlanId: "floor", style: "木色", rooms: [], birdseyeCandidates: [candidate], snapshots: [{ id: "snapshot", name: "定稿", title: "图册", createdAt: "fixture", complete: true, sections: [{ title: "鸟瞰", imageAssetId: "result", details: [] }], assetIds: ["result"] }] };
    const next = removeInteriorCandidate(state, { kind: "birdseye" }, "result");
    expect(next.birdseyeCandidates).toEqual([]);
    expect(state.birdseyeCandidates).toHaveLength(1);
    expect(interiorAssetUsage(next, "result")).toContain("定稿");
    expect(() => removeInteriorCandidate({ ...state, birdseyeAssetId: "result" }, { kind: "birdseye" }, "result")).toThrow("已被采用");
});

test("refinement inputs and pending edits must be retained until dependents are cleared", () => {
    const state: InteriorWorkflowState = { stage: 3, floorPlanId: "floor", style: "木色", rooms: [], birdseyeCandidates: [candidate, { ...candidate, assetId: "refined", sourceAssetIds: ["result"] }] };
    expect(() => removeInteriorCandidate(state, { kind: "birdseye" }, "result")).toThrow("其他候选仍依赖");
    const next = removeInteriorCandidate(state, { kind: "birdseye" }, "refined");
    expect(removeInteriorCandidate(next, { kind: "birdseye" }, "result").birdseyeCandidates).toEqual([]);
    expect(() => removeInteriorCandidate({ ...next, pendingRefinement: { target: { kind: "birdseye" }, sourceAssetId: "result" } }, { kind: "birdseye" }, "result")).toThrow("正在精修");
});
