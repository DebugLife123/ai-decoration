import { cadFloorPlanTransform } from "./cad-floor-plan-registration";
import { cadRoomLinkSources } from "./cad-room-links";
import { readProjectCadPlanSource } from "./cad-room-structure";
import { cadOutlineStructureLayer } from "./cad-room-topology";
import { dxfSourceKey, dxfUnitMillimeters } from "./dxf-floor-plan";
import { collectDxfOutlines } from "./dxf-floor-plan-geometry";
import { cadFurnitureShapeFromDxf, fitCadFurniture, listCadFurniture } from "./floor-plan-editor/cad-furniture";
import { furnitureProfileFromCadBlock } from "./floor-plan-editor/furniture-symbols";
import { planDistance, planInterpolate, planPositionMm, pointInPlanPolygon, projectToSegment } from "./floor-plan-editor/layout";
import type { ProjectCadDrawing } from "./project-cad-drawing";
import { roomCameraColor, roomCameraGeometry, roomLocationBounds, type RoomCamera, type RoomLocation, type RoomPoint } from "./room-location";

type Bounds = ReturnType<typeof roomLocationBounds>;
type CadCircle = { handle: string; rootHandle: string; layer: string; center: RoomPoint; radius: number; diameterMm: number };
type CadEdge = { start: RoomPoint; end: RoomPoint; length: number };

let cachedOutlines: { source: Awaited<ReturnType<typeof readProjectCadPlanSource>>; geometry: ReturnType<typeof collectDxfOutlines> } | undefined;

export function cadRoomSourceGeometry(source: Awaited<ReturnType<typeof readProjectCadPlanSource>>) {
    if (cachedOutlines?.source !== source) cachedOutlines = { source, geometry: collectDxfOutlines(source) };
    return cachedOutlines.geometry;
}

function overlappingRoomCircles(circles: CadCircle[], roomPolygon: RoomPoint[]) {
    const inside = circles.filter(({ center, radius, diameterMm }) =>
        diameterMm >= 250 && diameterMm <= 1800 && pointInPlanPolygon(center, roomPolygon)
        && roomPolygon.every((start, index) => planDistance(center,
            projectToSegment(center, start, roomPolygon[(index + 1) % roomPolygon.length]).point) >= radius - 0.01))
        .sort((a, b) => b.radius - a.radius);
    // A concentric inner ring can also intersect a neighboring circle, so keep
    // the outer contour before searching for partial overlaps.
    const candidates: CadCircle[] = [];
    for (const circle of inside) {
        if (!candidates.some((other) => planDistance(other.center, circle.center) <= circle.radius * 0.01)) {
            candidates.push(circle);
        }
    }
    const overlapping = new Set<string>();
    for (let index = 0; index < candidates.length; index++) {
        const first = candidates[index];
        for (let next = index + 1; next < candidates.length; next++) {
            const second = candidates[next];
            const separation = planDistance(first.center, second.center);
            // Nested contours and tangent circles do not establish two overlapping objects.
            const tolerance = Math.min(first.radius, second.radius) * 0.05;
            if (separation <= Math.abs(first.radius - second.radius) + tolerance
                || separation >= first.radius + second.radius - tolerance) continue;
            overlapping.add(first.handle);
            overlapping.add(second.handle);
        }
    }
    return new Map(candidates.filter(({ handle }) => overlapping.has(handle)).map((circle) => [circle.handle, circle]));
}

function clipLine(start: RoomPoint, end: RoomPoint, bounds: Bounds): [RoomPoint, RoomPoint] | undefined {
    let from = 0, to = 1;
    const dx = end.x - start.x, dy = end.y - start.y;
    for (const [step, offset] of [
        [-dx, start.x - bounds.left], [dx, bounds.right - start.x],
        [-dy, start.y - bounds.top], [dy, bounds.bottom - start.y],
    ]) {
        if (step === 0) {
            if (offset < 0) return;
            continue;
        }
        if (step < 0) from = Math.max(from, offset / step);
        else to = Math.min(to, offset / step);
        if (from >= to) return;
    }
    return [planInterpolate(start, end, from), planInterpolate(start, end, to)];
}

export async function readCadRoomLinework(drawing: ProjectCadDrawing, location: RoomLocation, image: { width: number; height: number },
    signal: AbortSignal, camera?: RoomCamera) {
    const registration = drawing.registration;
    if (!registration || registration.floorPlanId !== location.floorPlanId
        || registration.width !== image.width || registration.height !== image.height) {
        throw new Error("当前户型与 CAD 坐标尚未配准。");
    }
    const source = await readProjectCadPlanSource(drawing);
    signal.throwIfAborted();
    const cadUnit = dxfUnitMillimeters(source.header?.["$INSUNITS"]);
    const { width, height } = image;
    const transform = cadFloorPlanTransform(registration);
    const toPixels = ({ x, y }: RoomPoint) => ({ x: x * width, y: y * height });
    const [first, second] = registration.points;
    const cadUnitsPerPixel = planDistance(first.cad, second.cad) / planDistance(toPixels(first.image), toPixels(second.image));
    if (!Number.isFinite(cadUnitsPerPixel) || cadUnitsPerPixel <= 0) throw new Error("CAD 配准比例无效。");
    const unit = cadUnit === undefined ? undefined : cadUnitsPerPixel * cadUnit;
    const coordinateScale = unit ?? cadUnitsPerPixel;
    const coordinateUnit = unit === undefined ? "CAD 图纸单位" : "mm";

    const geometry = cadRoomSourceGeometry(source);
    const project = (point: RoomPoint) => toPixels(transform.toImage(point));
    const roomPolygon = location.points.map(toPixels);
    const dividers = (drawing.floorPlanCrop?.dividers ?? []).map(({ start, end }) => ({ start: project(start), end: project(end) }))
        .filter(({ start, end }) => pointInPlanPolygon(planInterpolate(start, end, 0.5), roomPolygon));
    const dividerHint = dividers.map(({ start, end }) => "开放分界两端 "
        + planPositionMm(start, coordinateScale) + " → " + planPositionMm(end, coordinateScale)
        + "，跨度 " + Math.round(planDistance(start, end) * coordinateScale) + " " + coordinateUnit + "，保持通行。").join("\n");
    const reserved = new Set(drawing.roomLinks?.flatMap((link) => cadRoomLinkSources(link).map(({ handle }) => handle.toUpperCase())));
    const circles = cadUnit === undefined ? [] : geometry.outlines.flatMap(({ circle, source, layer }) => {
        if (!circle || !source || (layer !== "0" && !isFurnitureLayer(layer))) return [];
        const rootHandle = source.within?.[0]?.handle ?? source.handle;
        return [{ handle: dxfSourceKey(source), rootHandle, layer, center: project(circle.center),
            radius: circle.radius / cadUnitsPerPixel, diameterMm: circle.radius * cadUnit * 2 }];
    });
    const overlappingCircles = [...overlappingRoomCircles(circles, roomPolygon).values()];
    const circleRoots = new Set(overlappingCircles.map(({ rootHandle }) => rootHandle));
    const measuredCircles = overlappingCircles.filter(({ rootHandle }) => !reserved.has(rootHandle))
        .map(({ handle, rootHandle, layer, center, diameterMm }) => ({
            center, category: "相叠圆形轮廓（用途未标注）", handle, rootHandle, layer, blockName: undefined,
            width: diameterMm, depth: diameterMm, diameterMm,
        }));
    const candidateFurniture = [...listCadFurniture(geometry)].flatMap(([layer, candidates]) => candidates.flatMap((candidate) => {
        const handle = candidate.source?.handle
            ?? candidate.outlines.find(({ source }) => source?.within?.length)?.source?.within?.[0]?.handle;
        if (!handle || candidate.source?.type === "HATCH" || reserved.has(handle) || circleRoots.has(handle)) return [];
        const profile = furnitureProfileFromCadBlock(candidate.name);
        if (!profile && !isFurnitureLayer(layer)) return [];
        const circular = candidate.source?.type === "CIRCLE" || candidate.source?.type === "ELLIPSE";
        const shape = cadFurnitureShapeFromDxf(candidate, project);
        if (!shape) return [];
        const { left, top, right, bottom } = shape.bounds;
        const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
        if (!corners.every((point) => pointInPlanPolygon(point, roomPolygon))) return [];
        const fitted = fitCadFurniture(shape, coordinateScale, 0);
        if (!fitted) return [];
        return [{ center: fitted.center, category: profile?.label ?? (circular ? "圆形轮廓（用途未标注）"
            : candidate.name ? "家具图块（类别未标注）" : "家具层闭合轮廓（用途未标注）"),
            blockName: candidate.name, handle, rootHandle: handle, layer, width: fitted.widthMm, depth: fitted.depthMm, diameterMm: undefined }];
    }));
    const furniture = [...measuredCircles, ...candidateFurniture].sort((a, b) => a.center.y - b.center.y || a.center.x - b.center.x)
        .map((item, index) => ({ ...item, label: `C${index + 1}` }));
    const bounds = roomLocationBounds(location);
    const margin = unit === undefined ? Math.min((bounds.right - bounds.left) * width, (bounds.bottom - bounds.top) * height) * 0.1 : 450 / unit;
    const cameraStart = camera && toPixels(camera.start);
    const frame = {
        left: Math.max(0, Math.min(bounds.left * width - margin, (cameraStart?.x ?? Infinity) - margin / 4)),
        top: Math.max(0, Math.min(bounds.top * height - margin, (cameraStart?.y ?? Infinity) - margin / 4)),
        right: Math.min(width, Math.max(bounds.right * width + margin, (cameraStart?.x ?? -Infinity) + margin / 4)),
        bottom: Math.min(height, Math.max(bounds.bottom * height + margin, (cameraStart?.y ?? -Infinity) + margin / 4)),
    };
    const segments: Array<[RoomPoint, RoomPoint]> = [];
    const layers = new Map<string, number>();
    const straightRuns = new Map<string, { layer: string; start: RoomPoint; end: RoomPoint; length: number }>();
    const structure = { wall: new Map<string, CadEdge>(), door: new Map<string, CadEdge>(), window: new Map<string, CadEdge>() };
    const nearBoundary = (point: RoomPoint) => roomPolygon.some((start, index) =>
        planDistance(point, projectToSegment(point, start, roomPolygon[(index + 1) % roomPolygon.length]).point) <= margin);
    let outlineCount = 0;
    for (const outline of geometry.outlines) {
        // Reject outlines outside the crop before clipping each individual edge.
        const points = outline.points.map(project);
        if (points.every(({ x }) => x < frame.left) || points.every(({ x }) => x > frame.right)
            || points.every(({ y }) => y < frame.top) || points.every(({ y }) => y > frame.bottom)) continue;
        const before = segments.length;
        const straight = outline.straightEdges && new Set(outline.straightEdges);
        const edgeCount = outline.closed ? points.length : points.length - 1;
        for (let index = 0; index < edgeCount; index++) {
            const line = clipLine(points[index], points[(index + 1) % points.length], frame);
            if (!line) continue;
            segments.push(line);
            if (straight && !straight.has(index)) continue;
            const [start, end] = line;
            const length = planDistance(start, end) * coordinateScale;
            if (unit !== undefined && length < 300) continue;
            const coords = [planPositionMm(start, coordinateScale), planPositionMm(end, coordinateScale)].sort();
            const key = coords.join(" ");
            if (!straightRuns.has(key)) straightRuns.set(key, { layer: outline.layer, start, end, length });
        }
        if (segments.length !== before) {
            outlineCount++;
            layers.set(outline.layer, (layers.get(outline.layer) ?? 0) + 1);
            const kind = cadOutlineStructureLayer(outline);
            const source = outline.source;
            const handle = source?.within?.[0]?.handle ?? source?.handle;
            if (kind && handle) {
                const found = structure[kind];
                for (const [start, end] of segments.slice(before)) {
                    const length = planDistance(start, end) * coordinateScale;
                    if (length <= (found.get(handle)?.length ?? 0) || (unit !== undefined && length < 300)) continue;
                    if ([start, planInterpolate(start, end, 0.5), end].every(nearBoundary)) found.set(handle, { start, end, length });
                }
            }
        }
    }
    if (!segments.length) throw new Error("当前房间范围内未找到可读取的 DXF 线稿。");
    const layerList = [...layers].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([layer, count]) => `${layer}（${count}）`).join("、");
    const examples = [...straightRuns.values()].sort((a, b) => b.length - a.length).slice(0, 16);
    const structuralEdges = ([["墙", structure.wall], ["门", structure.door], ["窗", structure.window]] as const)
        .flatMap(([name, edges]) => [...edges.values()].sort((a, b) => b.length - a.length).slice(0, 4)
            .map(({ start, end, length }) => name + "层 " + planPositionMm(start, coordinateScale) + " → "
                + planPositionMm(end, coordinateScale) + "，可见线长 " + Math.round(length) + " " + coordinateUnit));
    const structureHint = structuralEdges.length ? "房间边缘的 CAD 图层线段候选（户型底图左上为原点，X 向右、Y 向下）。请结合原图核对走向和开口，线段可见长度只描述图元本身。\n"
        + structuralEdges.map((edge) => "- " + edge).join("\n") : "";
    const evidence = [
        `已从 DXF 提取局部 CAD 线稿，共 ${outlineCount} 条图元轮廓、${layers.size} 个图层。主要图层及数量为 ${layerList}。`,
        `房间${location.approximate ? "推算范围" : location.origin === "cad" ? "轮廓" : "选区"}的 CAD 模型空间顶点（原图单位）：${location.points.map((point) => {
            const { x, y } = transform.toCad(point);
            return `(${x.toFixed(2)}, ${y.toFixed(2)})`;
        }).join(" → ")}。`,
        furniture.length ? `从家具图层、已知家具块及相叠圆形轮廓读取了 ${furniture.length} 个未关联的对象。CAD 来源：${furniture.map(({ label, layer, handle, blockName }) =>
            `${label} · ${layer} · 图元 ${handle}${blockName ? ` · ${blockName}` : ""}`).join("、")}。` : "",
        unit === undefined ? "DXF 未标明可识别的长度单位，坐标按原图单位表示。" : "",
        structureHint, dividerHint,
        examples.length ? `较长的原图直线在参考图裁切范围内的坐标如下。原点为户型底图左上，X 向右、Y 向下，单位为 ${coordinateUnit}。线段的用途以平面图及已关联图元为准。` : "",
        ...examples.map(({ layer, start, end, length }) =>
            `- ${layer} ${planPositionMm(start, coordinateScale)} → ${planPositionMm(end, coordinateScale)}，可见线长 ${Math.round(length)} ${coordinateUnit}。`),
    ].filter(Boolean).join("\n");

    const cropWidth = frame.right - frame.left, cropHeight = frame.bottom - frame.top;
    const scale = 1600 / Math.max(cropWidth, cropHeight);
    const referenceWidth = Math.ceil(cropWidth * scale), referenceHeight = Math.ceil(cropHeight * scale);
    function toReferencePoint(point: RoomPoint) {
        return {
            x: (point.x * width - frame.left) * scale / referenceWidth,
            y: (point.y * height - frame.top) * scale / referenceHeight,
        };
    }

    function createReference(camera: RoomCamera) {
        signal.throwIfAborted();
        const canvas = document.createElement("canvas");
        canvas.width = referenceWidth;
        canvas.height = referenceHeight;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法绘制 CAD 局部线稿。");
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.scale(scale, scale);
        context.translate(-frame.left, -frame.top);
        context.strokeStyle = "#222";
        context.lineWidth = 2 / scale;
        context.beginPath();
        for (const [start, end] of segments) {
            context.moveTo(start.x, start.y);
            context.lineTo(end.x, end.y);
        }
        context.stroke();

        context.textAlign = "center";
        context.textBaseline = "middle";
        context.font = `bold ${20 / scale}px sans-serif`;
        context.fillStyle = "#1d4ed8";
        context.strokeStyle = "#fff";
        context.lineWidth = 4 / scale;
        for (const { center, label } of furniture) {
            context.strokeText(label, center.x, center.y);
            context.fillText(label, center.x, center.y);
        }

        context.strokeStyle = "#2563eb";
        context.lineWidth = 2.5 / scale;
        context.setLineDash([7 / scale, 4 / scale]);
        context.beginPath();
        location.points.map(toPixels).forEach(({ x, y }, index) => index ? context.lineTo(x, y) : context.moveTo(x, y));
        context.closePath();
        context.stroke();

        context.strokeStyle = "#047857";
        context.beginPath();
        for (const { start, end } of dividers) {
            context.moveTo(start.x, start.y);
            context.lineTo(end.x, end.y);
        }
        context.stroke();

        const direction = clipLine(toPixels(camera.start), toPixels(camera.end), frame);
        const end = direction?.[1];
        const displayCamera = end ? { ...camera, end: { x: end.x / width, y: end.y / height } } : camera;
        const marker = roomCameraGeometry(displayCamera, width, height, Math.min(cropWidth, cropHeight));
        context.setLineDash([]);
        context.strokeStyle = context.fillStyle = roomCameraColor;
        context.lineWidth = 3 / scale;
        context.beginPath();
        context.moveTo(marker.start.x, marker.start.y);
        context.lineTo(marker.end.x, marker.end.y);
        for (const wing of marker.wings) {
            context.moveTo(wing.x, wing.y);
            context.lineTo(marker.end.x, marker.end.y);
        }
        context.stroke();
        context.beginPath();
        context.arc(marker.start.x, marker.start.y, 5 / scale, 0, 2 * Math.PI);
        context.fill();
        return canvas.toDataURL("image/png");
    }
    return { unit, evidence, furniture, overlappingCircles, coordinateScale, coordinateUnit, createReference, toReferencePoint, outlineCount, structure, structureHint, dividerHint };
}

function isFurnitureLayer(layer: string) {
    return /^(?:FF[-_]FURN(?:ITURE)?|(?:\d+[-_])?(?:活动家具|固定家具|家具|家具线))$/i.test(layer.trim());
}
