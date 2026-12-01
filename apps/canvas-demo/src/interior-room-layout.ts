import type { InteriorRoomFurniturePlan, InteriorWorkflowRoom } from "./interior-workflow-persistence";
import { isRoomCameraValid, isRoomLocationValid, type RoomCamera, type RoomPoint } from "./room-location";
import { normalizeRoomPerspective, roomPerspectiveVersion, type RoomPerspective } from "./room-perspective";

export type InteriorRoomCameraView = { name: string; prompt: string; note?: string; designerEdited?: boolean };
type RoomViewLandmarks = { front?: string; left?: string; right?: string };
export type InteriorRoomLayoutAnalysis = {
    floorPlanId: string;
    cadRevision?: string;
    roomName: string;
    roomType: string;
    points: RoomPoint[];
    camera?: RoomCamera;
    space?: string;
    landmarks?: RoomViewLandmarks;
    perspective?: RoomPerspective | null;
    perspectiveVersion?: number;
    views?: InteriorRoomCameraView[];
};
export type InteriorRoomLayoutResult = { furniturePlan: InteriorRoomFurniturePlan[]; camera: RoomCamera; space: string; landmarks: RoomViewLandmarks; perspective?: RoomPerspective | null; perspectiveVersion?: number };
export type InteriorRoomLayoutRequest = { imageDataUrl: string; roomName: string; roomType: string; points: RoomPoint[]; camera?: RoomCamera; furniturePlan?: InteriorRoomFurniturePlan[]; preserveFurniturePlan?: boolean; includePerspective?: boolean; cadCrop?: boolean };

export function isRoomCameraAxisAligned({ start, end }: RoomCamera) {
    return start.x === end.x || start.y === end.y;
}

export function hasCurrentRoomLayout(room: InteriorWorkflowRoom, floorPlanId: string) {
    const analysis = room.layoutAnalysis;
    return Boolean(analysis && isRoomCameraValid(analysis.camera) && analysis.floorPlanId === floorPlanId && analysis.roomName === room.name && analysis.roomType === room.type
        && JSON.stringify(analysis.points) === JSON.stringify(room.location?.points));
}

export function getRoomCamera(room: InteriorWorkflowRoom, floorPlanId: string) {
    if (!isRoomLocationValid(room.location, floorPlanId)) return;
    if (room.camera?.origin === "manual" && isRoomCameraValid(room.camera)) return room.camera;
    if (hasCurrentRoomLayout(room, floorPlanId)) return room.layoutAnalysis?.camera;
}

export function roomCameraPrompt({ start, end }: RoomCamera, landmarks?: RoomViewLandmarks, planNumber = 1) {
    const horizontal = Math.sign(end.x - start.x);
    const vertical = Math.sign(end.y - start.y);
    const direction = (x: number, y: number) => [y < 0 ? "上" : y > 0 ? "下" : "", x < 0 ? "左" : x > 0 ? "右" : ""].join("");
    const front = direction(horizontal, vertical);
    const left = direction(vertical, -horizontal);
    const right = direction(-vertical, horizontal);
    return [
        `机位：从第${planNumber}张图的红点出发，沿红箭头向图纸${front}方取景，保持人眼高度、水平透视。画面左右以站在红点看向箭头为准。`,
        ...(horizontal && vertical ? [] : [`图纸${left}侧对应画面左侧，图纸${right}侧对应画面右侧。`]),
        landmarks?.front && `画面正前方是${landmarks.front}。`,
        landmarks?.left && `画面左侧是${landmarks.left}。`,
        landmarks?.right && `画面右侧是${landmarks.right}。`,
        "保持站位和朝向，允许家具被遮挡或出画，避免为展示家具而转动镜头。",
    ].filter(Boolean).join("\n");
}

export function normalizeRoomFurniturePlan(value: unknown): InteriorRoomFurniturePlan[] {
    if (!Array.isArray(value)) throw new Error("AI 未返回房间家具清单，请重试识别。");
    return value.map((entry) => {
        if (!entry || typeof entry !== "object") throw new Error("AI 返回的房间家具格式不完整，请重试识别。");
        const item = entry as Record<string, unknown>;
        if (typeof item.category !== "string" || !item.category.trim() || typeof item.relativePosition !== "string" || !item.relativePosition.trim()
            || !(item.count === null || (typeof item.count === "number" && Number.isInteger(item.count) && item.count > 0))) {
            throw new Error("AI 返回的家具品类、数量或相对位置无效，请重试识别。");
        }
        return { category: item.category.trim(), count: item.count as number | null, relativePosition: item.relativePosition.trim(),
            ...(typeof item.orientation === "string" && item.orientation.trim() ? { orientation: item.orientation.trim() } : {}),
            ...(typeof item.appearance === "string" && item.appearance.trim() ? { appearance: item.appearance.trim() } : {}) };
    });
}

export function roomFurniturePlanValidationError(items: InteriorRoomFurniturePlan[] | undefined) {
    if (!items) return "房间家具布局尚未完成识别。";
    if (items.some((item) => !item.category.trim() || !item.relativePosition.trim())) return "请补全每件家具的类别和位置，再开始生图。";
    if (items.some((item) => item.count !== null && (!Number.isInteger(item.count) || item.count < 1))) return "家具数量必须为正整数，或留空表示数量待辨认。";
    return undefined;
}

export function normalizeRoomLayout(value: unknown): InteriorRoomLayoutResult {
    if (!value || typeof value !== "object") throw new Error("AI 返回的房间布局格式不完整，请重试。");
    const result = value as Record<string, unknown>;
    const furniturePlan = normalizeRoomFurniturePlan(result.furniturePlan);
    if (!isRoomCameraValid(result.camera)) throw new Error("AI 未返回有效的拍摄方向，请重试或在户型图上画箭头。");
    const { start, end, origin } = result.camera;
    const tip = { x: end.x, y: end.y };
    const needsAlignment = origin === "ai" && !isRoomCameraAxisAligned(result.camera);
    if (needsAlignment) {
        if (Math.abs(end.x - start.x) >= Math.abs(end.y - start.y)) tip.y = start.y;
        else tip.x = start.x;
    }
    const landmarks: RoomViewLandmarks = {};
    if (!needsAlignment && result.landmarks && typeof result.landmarks === "object") {
        const values = result.landmarks as Record<string, unknown>;
        for (const key of ["front", "left", "right"] as const) {
            const value = values[key];
            if (typeof value === "string" && value.trim()) landmarks[key] = value.trim();
        }
    }
    return {
        furniturePlan, camera: { start: { x: start.x, y: start.y }, end: tip, origin },
        space: typeof result.space === "string" ? result.space.trim() : "", landmarks,
        ...(result.perspectiveVersion === roomPerspectiveVersion ? {
            perspective: normalizeRoomPerspective(result.perspective), perspectiveVersion: roomPerspectiveVersion,
        } : {}),
    };
}

export function roomFurniturePlanText(furniturePlan: InteriorRoomFurniturePlan[] | undefined) {
    return (furniturePlan ?? []).filter((item) => item.category.trim()).map((item) => [
        item.category,
        item.count === null ? "" : `数量 ${item.count}`,
        item.relativePosition,
        item.orientation && `朝向 ${item.orientation}`,
        item.appearance,
    ].filter(Boolean).join("，")).map((line) => `- ${line}`).join("\n");
}

export function roomDesignPromptDraft(room: InteriorWorkflowRoom) {
    const layout = roomFurniturePlanText(room.furniturePlan);
    return [
        room.layoutAnalysis?.space && `空间结构：${room.layoutAnalysis.space}`,
        layout ? `家具布局：\n${layout}` : "",
        room.furniturePlanSource === "manual" && room.furniturePlan?.length === 0 ? "家具按设计要求布置，图纸上的家具符号仅供参考。" : "",
        room.brief.trim(),
    ].filter(Boolean).join("\n\n");
}

export class InteriorRoomLayoutTimeout extends Error {}

export async function analyzeInteriorRoomLayout(input: InteriorRoomLayoutRequest, signal: AbortSignal) {
    const response = await fetch("/api/ai/analyze-room-layout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal });
    if (response.status === 404) throw new Error("房间家具与机位分析接口未加载，请重启画布模块的 Demo 服务后重试；本次未开始生图。");
    const result = await response.json() as InteriorRoomLayoutResult & { error?: string };
    if (response.status === 504) throw new InteriorRoomLayoutTimeout(result.error || "房间布局分析超时。");
    if (!response.ok) throw new Error(result.error || "房间家具与机位分析失败，本次未开始生图，请重试。");
    return normalizeRoomLayout(result);
}
