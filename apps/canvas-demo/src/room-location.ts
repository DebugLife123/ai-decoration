import { dxfPointToImage, getDxfImageTransform, type DxfFloorPlan, type DxfOutline } from "./dxf-floor-plan";

import { drawRoomCameraFan, roomCameraFan, type RoomFrame } from "./room-camera-frame";

export type RoomPoint = { x: number; y: number };
export type RoomCamera = { start: RoomPoint; end: RoomPoint; origin: "manual" | "plan" | "ai" };
export type RoomLocation = { floorPlanId: string; origin: "cad" | "manual" | "ai"; points: RoomPoint[]; approximate?: true };
export type RoomLocationAnnotation = { name: string; location: RoomLocation };
export type RoomLocationBounds = { left: number; top: number; right: number; bottom: number };
export type RoomLocationReferenceOptions = { frame?: RoomFrame; preservePlanDetails?: boolean; fullPlan?: boolean; camera?: RoomCamera; cameraDetail?: { roomName: string; front?: string } };

export function isRoomCameraValid(value: unknown): value is RoomCamera {
    if (!value || typeof value !== "object") return false;
    const { start, end, origin } = value as RoomCamera;
    return ["manual", "plan", "ai"].includes(origin) && [start, end].every((point) =>
        point && [point.x, point.y].every((coordinate) => Number.isFinite(coordinate) && coordinate >= 0 && coordinate <= 1)
    ) && (start.x !== end.x || start.y !== end.y);
}

export function roomCameraGeometry(camera: RoomCamera, width: number, height: number, markerScale = Math.min(width, height)) {
    const start = { x: camera.start.x * width, y: camera.start.y * height };
    const end = { x: camera.end.x * width, y: camera.end.y * height };
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const length = Math.min(markerScale * 0.035, Math.hypot(end.x - start.x, end.y - start.y) / 2);
    const wing = (offset: number) => ({ x: end.x - Math.cos(angle + offset) * length, y: end.y - Math.sin(angle + offset) * length });
    return { start, end, wings: [wing(0.5), wing(-0.5)], strokeWidth: markerScale * 0.006 };
}

export const roomCameraColor = "#ef4444";

export function normalizeRoomPolygon(value: unknown): RoomPoint[] | undefined {
    if (!Array.isArray(value)) return;
    const points: RoomPoint[] = [];
    for (const point of value) {
        if (!point || typeof point !== "object" || ![point.x, point.y].every((n) => typeof n === "number" && n >= 0 && n <= 1)) return;
        const last = points.at(-1);
        if (last?.x !== point.x || last?.y !== point.y) points.push({ x: point.x, y: point.y });
    }
    if (points.length > 1 && points[0].x === points.at(-1)?.x && points[0].y === points.at(-1)?.y) points.pop();
    if (!isRoomLocationValid({ floorPlanId: "", origin: "manual", points }, "")) return;
    const cross = (a: RoomPoint, b: RoomPoint, c: RoomPoint) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const within = (point: RoomPoint, a: RoomPoint, b: RoomPoint) => point.x >= Math.min(a.x, b.x) && point.x <= Math.max(a.x, b.x)
        && point.y >= Math.min(a.y, b.y) && point.y <= Math.max(a.y, b.y);
    for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        const c = points[(i + 2) % points.length];
        if (cross(a, b, c) === 0 && (within(c, a, b) || within(a, b, c))) return;
        for (let j = i + 2; j < points.length; j++) {
            if (i === 0 && j === points.length - 1) continue;
            const c = points[j], d = points[(j + 1) % points.length];
            const [abC, abD, cdA, cdB] = [cross(a, b, c), cross(a, b, d), cross(c, d, a), cross(c, d, b)];
            if ((abC * abD < 0 && cdA * cdB < 0) || (abC === 0 && within(c, a, b)) || (abD === 0 && within(d, a, b))
                || (cdA === 0 && within(a, c, d)) || (cdB === 0 && within(b, c, d))) return;
        }
    }
    return points;
}

export function isRoomLocationValid(location: RoomLocation | undefined, floorPlanId: string): location is RoomLocation {
    if (!location || location.floorPlanId !== floorPlanId || location.points.length < 3) return false;
    if (location.points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1)) return false;
    return Math.abs(location.points.reduce((sum, point, index) => {
        const next = location.points[(index + 1) % location.points.length];
        return sum + point.x * next.y - next.x * point.y;
    }, 0)) > 0;
}

export function locateCadRoom(plan: DxfFloorPlan, outline: DxfOutline, floorPlanId: string, width: number, height: number): RoomLocation {
    const transform = getDxfImageTransform(plan, width, height);
    const points = outline.points.map((point) => {
        const { x, y } = dxfPointToImage(point, transform);
        return { x: x / width, y: y / height };
    });
    return { floorPlanId, origin: "cad", points };
}

export function roomRectangle(a: RoomPoint, b: RoomPoint): RoomPoint[] {
    const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x), top = Math.min(a.y, b.y), bottom = Math.max(a.y, b.y);
    return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
}

export function roomLocationBounds(location: RoomLocation): RoomLocationBounds {
    return {
        left: Math.min(...location.points.map(({ x }) => x)),
        top: Math.min(...location.points.map(({ y }) => y)),
        right: Math.max(...location.points.map(({ x }) => x)),
        bottom: Math.max(...location.points.map(({ y }) => y)),
    };
}

export function roomLabelPoint(points: RoomPoint[]): RoomPoint {
    const levels = [...new Set(points.map(({ y }) => y))].sort((a, b) => a - b);
    const centerY = (levels[0] + levels[levels.length - 1]) / 2;
    const centerX = (Math.min(...points.map(({ x }) => x)) + Math.max(...points.map(({ x }) => x))) / 2;
    let best = { x: centerX, y: centerY, width: 0 };
    for (let index = 1; index < levels.length; index++) {
        const y = (levels[index - 1] + levels[index]) / 2;
        const intersections = points.flatMap((a, i) => {
            const b = points[(i + 1) % points.length];
            return (a.y > y) === (b.y > y) ? [] : [a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y)];
        }).sort((a, b) => a - b);
        for (let i = 1; i < intersections.length; i += 2) {
            const left = intersections[i - 1], right = intersections[i];
            const width = Math.min(right - left, (levels[index] - levels[index - 1]) * 2);
            if (width > best.width) best = { x: (left + right) / 2, y, width };
        }
    }
    return { x: best.x, y: best.y };
}

function roomCameraCrop(location: RoomLocation, camera: RoomCamera, width: number, height: number) {
    const bounds = roomLocationBounds(location);
    const marginX = (bounds.right - bounds.left) / 2;
    const marginY = (bounds.bottom - bounds.top) / 2;
    return {
        left: Math.floor(Math.max(0, Math.min(bounds.left, camera.start.x, camera.end.x) - marginX) * width),
        top: Math.floor(Math.max(0, Math.min(bounds.top, camera.start.y, camera.end.y) - marginY) * height),
        right: Math.ceil(Math.min(1, Math.max(bounds.right, camera.start.x, camera.end.x) + marginX) * width),
        bottom: Math.ceil(Math.min(1, Math.max(bounds.bottom, camera.start.y, camera.end.y) + marginY) * height),
    };
}

export async function createRoomLocationReference(url: string, location: RoomLocation, signal: AbortSignal, label?: string, annotations: RoomLocationAnnotation[] = [], options: RoomLocationReferenceOptions = {}): Promise<string> {
    signal.throwIfAborted();
    if (!isRoomLocationValid(location, location.floorPlanId)) throw new Error("请先确认房间在当前户型图中的位置。");
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = url;
    try { await image.decode(); }
    catch { signal.throwIfAborted(); throw new Error("无法读取户型图，请重新选择图片后生成。"); }
    signal.throwIfAborted();
    const { naturalWidth: width, naturalHeight: height } = image;
    const camera = options.camera;
    const detail = camera ? options.cameraDetail : undefined;
    const crop = detail && camera && !options.fullPlan ? roomCameraCrop(location, camera, width, height) : { left: 0, top: 0, right: width, bottom: height };
    const markerScale = Math.min(crop.right - crop.left, crop.bottom - crop.top);
    const fontSize = Math.max(12, Math.round(markerScale * 0.035));
    const headerHeight = detail ? fontSize * (detail.front ? 3 : 2) : 0;
    const canvas = document.createElement("canvas");
    canvas.width = crop.right - crop.left;
    canvas.height = crop.bottom - crop.top + headerHeight;
    const context = canvas.getContext("2d");
    if (!context || !width || !height) throw new Error("无法创建房间定位参考图。");
    context.save();
    context.translate(-crop.left, headerHeight - crop.top);
    context.drawImage(image, 0, 0);
    const drawLocation = (item: RoomLocation, text: string | undefined, active: boolean) => {
        context.beginPath();
        item.points.forEach(({ x, y }, index) => {
            if (index === 0) context.moveTo(x * width, y * height);
            else context.lineTo(x * width, y * height);
        });
        context.closePath();
        context.fillStyle = active ? `rgba(37,99,235,${options.preservePlanDetails ? 0.05 : 0.22})` : `rgba(14,165,233,${options.preservePlanDetails ? 0.015 : 0.08})`;
        context.strokeStyle = active ? "#2563eb" : "#0e7490";
        context.lineWidth = active ? options.preservePlanDetails ? 2.5 : 4 : options.preservePlanDetails ? 1.5 : 3;
        context.fill(); context.stroke();
        if ((detail && !options.fullPlan) || !text?.trim()) return;
        const left = Math.min(...item.points.map(({ x }) => x)) * width;
        const top = Math.min(...item.points.map(({ y }) => y)) * height;
        const fontSize = Math.max(options.preservePlanDetails ? 12 : 16, Math.round(Math.min(width, height) * (options.preservePlanDetails ? 0.019 : 0.026)));
        const padding = Math.max(5, Math.round(fontSize * 0.35));
        context.font = `600 ${fontSize}px sans-serif`;
        const textWidth = context.measureText(text.trim()).width;
        const labelWidth = textWidth + padding * 2;
        const labelHeight = fontSize + padding * 2;
        const x = Math.max(0, Math.min(canvas.width - labelWidth, left));
        const y = Math.max(labelHeight, top);
        context.fillStyle = active ? `rgba(37,99,235,${options.preservePlanDetails ? 0.78 : 0.94})` : `rgba(14,116,144,${options.preservePlanDetails ? 0.68 : 0.94})`;
        context.fillRect(x, y - labelHeight, labelWidth, labelHeight);
        context.fillStyle = "#ffffff";
        context.textBaseline = "middle";
        context.fillText(text.trim(), x + padding, y - labelHeight / 2);
    };
    drawLocation(location, label, true);
    annotations.filter((item) => (options.fullPlan || item.name !== label) && isRoomLocationValid(item.location, location.floorPlanId)).forEach((item) => drawLocation(item.location, item.name, false));
    if (camera && (detail || camera.origin !== "plan")) {
        const { start, end, wings, strokeWidth } = roomCameraGeometry(camera, width, height, markerScale);
        if (options.frame) drawRoomCameraFan(context, roomCameraFan(camera, { width, height }, options.frame), strokeWidth * 0.35);
        context.beginPath();
        context.moveTo(start.x, start.y);
        context.lineTo(end.x, end.y);
        for (const wing of wings) {
            context.moveTo(wing.x, wing.y);
            context.lineTo(end.x, end.y);
        }
        context.lineCap = "round";
        context.strokeStyle = "#ffffff";
        context.lineWidth = strokeWidth * 1.6;
        context.stroke();
        context.strokeStyle = roomCameraColor;
        context.lineWidth = strokeWidth;
        context.stroke();
        context.beginPath();
        context.arc(start.x, start.y, strokeWidth, 0, Math.PI * 2);
        context.fillStyle = roomCameraColor;
        context.fill();
    }
    context.restore();
    if (detail) {
        const label = `${detail.roomName} · 红点为相机，红箭头为取景方向`;
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, headerHeight);
        context.fillStyle = "#b91c1c";
        context.font = `600 ${fontSize}px sans-serif`;
        context.textBaseline = "middle";
        context.fillText(label, fontSize / 2, fontSize, Math.max(1, canvas.width - fontSize));
        if (detail.front) context.fillText(`正前方：${detail.front}`, fontSize / 2, fontSize * 2.2, Math.max(1, canvas.width - fontSize));
    }
    try { return canvas.toDataURL("image/png"); }
    catch { throw new Error("户型图不允许生成定位参考，请重新上传为本地图片。"); }
}
