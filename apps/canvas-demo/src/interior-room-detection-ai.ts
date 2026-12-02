import type { InteriorRoomFurniturePlan } from "./interior-workflow-persistence";
import { normalizeRoomPolygon, type RoomPoint } from "./room-location";

export type InteriorRoomSuggestion = { name: string; type: string; brief: string; evidence?: string; locationHint?: string; confidence?: number; points?: RoomPoint[]; furniturePlan?: InteriorRoomFurniturePlan[] };

export type InteriorRoomDetectionRequest = { imageDataUrl: string; source?: "cad"; cadLabels?: { name: string; point: RoomPoint }[] };

export async function detectInteriorRooms(input: InteriorRoomDetectionRequest, signal: AbortSignal) {
    const response = await fetch("/api/ai/detect-rooms", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal });
    const result = await response.json() as { rooms?: InteriorRoomSuggestion[]; error?: string };
    if (!response.ok) throw new Error(result.error || "户型房间识别失败，请重试。");
    const rooms = Array.isArray(result.rooms) ? result.rooms.filter((room) => typeof room?.name === "string" && room.name.trim())
        .map((room) => ({ ...room, points: normalizeRoomPolygon(room.points) })) : [];
    if (!rooms.length) throw new Error("AI 没有识别到可确认的房间。");
    return rooms;
}
