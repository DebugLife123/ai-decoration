import { expect, test } from "vitest";
import { isRoomLocationValid, locateCadRoom, roomRectangle } from "../../../apps/canvas-demo/src/room-location";
import type { DxfFloorPlan, DxfOutline } from "../../../apps/canvas-demo/src/dxf-floor-plan";

const outline: DxfOutline = { id: "room", layer: "rooms", closed: true, area: 10000, points: [{ x: 100, y: 200 }, { x: 200, y: 200 }, { x: 200, y: 300 }, { x: 100, y: 300 }] };
const plan: DxfFloorPlan = { id: "cad", fileName: "plan.dxf", outlines: [outline], bounds: { x: 100, y: 200, width: 100, height: 100 }, skippedEntities: 0 };

test("CAD room coordinates align with the padded, centered raster and inverted Y axis", () => {
    const location = locateCadRoom(plan, outline, "floor", 212, 106);
    expect(isRoomLocationValid(location, "floor")).toBe(true);
    expect(location.points[0].x).toBeCloseTo(56 / 212);
    expect(location.points[0].y).toBeCloseTo(103 / 106);
    expect(location.points[2].x).toBeCloseTo(156 / 212);
    expect(location.points[2].y).toBeCloseTo(3 / 106);
});

test("manual drag direction does not change the selected room rectangle", () => {
    const forward = roomRectangle({ x: 0.1, y: 0.2 }, { x: 0.7, y: 0.8 });
    expect(roomRectangle({ x: 0.7, y: 0.8 }, { x: 0.1, y: 0.2 })).toEqual(forward);
    expect(isRoomLocationValid({ floorPlanId: "floor", origin: "manual", points: forward }, "floor")).toBe(true);
});

test("location saved for another floor plan, empty regions and out-of-image regions are rejected", () => {
    const location = locateCadRoom(plan, outline, "old-floor", 106, 106);
    expect(isRoomLocationValid(location, "new-floor")).toBe(false);
    expect(isRoomLocationValid({ ...location, points: roomRectangle({ x: 0.2, y: 0.3 }, { x: 0.2, y: 0.8 }) }, "old-floor")).toBe(false);
    expect(isRoomLocationValid({ ...location, points: roomRectangle({ x: -0.1, y: 0 }, { x: 1, y: 1 }) }, "old-floor")).toBe(false);
});
