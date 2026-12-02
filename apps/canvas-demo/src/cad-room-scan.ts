import type { IDxf, ITextEntity, IMtextEntity } from "dxf-parser";
import { nanoid } from "nanoid";
import polygonClipping, { type Polygon } from "polygon-clipping";
import { cadFloorPlanTransform, type CadFloorPlanRegistration } from "./cad-floor-plan-registration";
import { recognizeCadRoomFurniture } from "./cad-room-furniture-recognition";
import { cadRoomSourceGeometry, readCadRoomLinework } from "./cad-room-linework";
import { cadRoomLinkSources, type CadFurnitureLink, type CadRoomLink } from "./cad-room-links";
import { readCadRoomStructure, readProjectCadPlanSource } from "./cad-room-structure";
import { cadEnclosedRooms } from "./cad-room-topology";
import { cadOpenRoomBays, traceCadRooms } from "./cad-room-trace";
import { dxfUnitMillimeters, plainCadText } from "./dxf-floor-plan";
import { planPositionMm, planStructurePrompt, pointInPlanPolygon, type PlanFurniture } from "./floor-plan-editor/layout";
import { detectInteriorRooms, type InteriorRoomSuggestion } from "./interior-room-detection-ai";
import type { InteriorWorkflowRoom } from "./interior-workflow-persistence";
import type { ProjectCadDrawing } from "./project-cad-drawing";
import { isRoomLocationValid, normalizeRoomPolygon, roomLocationBounds, type RoomLocation, type RoomPoint } from "./room-location";

export type CadScannedRoom = { id: string; name: string; type: string; location?: RoomLocation; labelPoint?: RoomPoint; data?: CadRoomScanDetails };
export type CadRoomScan = { id: string; rooms: CadScannedRoom[]; labelsWithoutRange?: string[]; issue?: string };
export type CadRoomScanDetails = { summary: string; details: string[] };

const roomNameKey = (name: string) => name.trim().replace(/^会客厅$|^会客区$|^起居室$/, "客厅")
    .replace(/^饭厅$/, "餐厅").replace(/^主卧室$/, "主卧").replace(/^次卧室$/, "次卧");

function cadRoomType(label: string) {
    if (/卧|(?:客|儿童|老人|主人|长辈|小孩|女儿|儿子)房/.test(label)) return "卧室";
    if (/餐|厨/.test(label)) return "餐厨";
    if (/卫生|卫浴|洗手|浴室|[主公内客]卫/.test(label)) return "卫生间";
    if (/阳台|露台/.test(label)) return "阳台";
    if (/书房/.test(label)) return "书房";
    if (/玄关|入户/.test(label)) return "玄关";
    if (/客厅|会客|起居/.test(label)) return "客厅";
    return "其他";
}

function roomLabels(source: IDxf, registration: CadFloorPlanRegistration) {
    const { toImage } = cadFloorPlanTransform(registration);
    const labels = source.entities.flatMap((entity) => {
        if (entity.inPaperSpace || entity.visible === false || (entity.type !== "TEXT" && entity.type !== "MTEXT")) return [];
        const textEntity = entity as ITextEntity | IMtextEntity;
        const name = textEntity.text && plainCadText(textEntity.text);
        if (!name || name.length > 16 || !/^[\p{Script=Han}\s\dA-Za-z]+$/u.test(name)
            || !/(?:厅|房|卧|厨房|阳台|露台|卫生间|[主公内客]卫|卫浴|过道|走廊|玄关|入户|品茗|衣帽间|家政间|洗漱间|储藏|健身区)/.test(name)) return [];
        const point = "startPoint" in textEntity
            ? ((textEntity.halign || textEntity.valign) && textEntity.endPoint ? textEntity.endPoint : textEntity.startPoint)
            : textEntity.position;
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return [];
        const mapped = toImage(point);
        return mapped.x >= 0 && mapped.x <= 1 && mapped.y >= 0 && mapped.y <= 1 ? [{ name, point: mapped, cad: point, layer: entity.layer }] : [];
    });
    const namedLayers = labels.filter(({ layer }) => /^(?:FF[-_]TEXT|房间名(?:称)?|空间名称|A[-_]ROOM[-_](?:TEXT|TAG))$/i.test(layer?.trim() ?? ""));
    return namedLayers.length ? namedLayers : labels;
}

async function roomDetectionImage(floorPlan: Blob, labels: ReturnType<typeof roomLabels>) {
    const bitmap = await createImageBitmap(floorPlan);
    try {
        const canvas = document.createElement("canvas");
        const scale = Math.min(1.5, 1600 / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法绘制全屋识别图。");
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        context.font = "bold 18px sans-serif";
        context.fillStyle = "#164e63";
        context.strokeStyle = "#fff";
        context.lineWidth = 4;
        for (const { name, point } of labels) {
            context.strokeText(name, point.x * canvas.width, point.y * canvas.height);
            context.fillText(name, point.x * canvas.width, point.y * canvas.height);
        }
        return canvas.toDataURL("image/jpeg", 0.87);
    } finally {
        bitmap.close();
    }
}

function locationOverlap(first: RoomLocation, second: RoomLocation) {
    const polygon = ({ points }: RoomLocation): Polygon => [points.map(({ x, y }): [number, number] => [x, y])];
    const area = (ring: Polygon[number]) => Math.abs(ring.reduce((sum, [x, y], index) => {
        const [nextX, nextY] = ring[(index + 1) % ring.length];
        return sum + x * nextY - y * nextX;
    }, 0)) / 2;
    const a = polygon(first), b = polygon(second);
    try {
        const shared = polygonClipping.intersection(a, b).reduce((sum, [outer, ...holes]) =>
            sum + area(outer) - holes.reduce((total, hole) => total + area(hole), 0), 0);
        return shared / Math.max(area(a[0]), area(b[0]));
    } catch {
        return 0;
    }
}

function mergeRoomRanges(rooms: CadScannedRoom[], suggestions: InteriorRoomSuggestion[], floorPlanId: string, origin: "ai" | "cad",
    refreshableCadRooms: Set<string> = new Set(), approximate = false) {
    const next = rooms.slice();
    for (const suggestion of suggestions) {
        if (!suggestion.points) continue;
        const location: RoomLocation = { floorPlanId, origin, points: suggestion.points, ...(approximate ? { approximate: true } : {}) };
        const key = roomNameKey(suggestion.name);
        const overlaps = next.filter((room) => room.location && locationOverlap(room.location, location) >= (approximate ? 0.2 : 0.45));
        if (overlaps.length) {
            const matched = overlaps.length === 1 ? overlaps[0] : undefined;
            if (matched && origin === "cad" && (!approximate || matched.location?.approximate) && roomNameKey(matched.name) === key
                && refreshableCadRooms.delete(matched.id)) {
                next[next.indexOf(matched)] = { ...matched, location };
            }
            continue;
        }
        const unlocated = next.filter((room) => !room.location && roomNameKey(room.name) === key);
        if (unlocated.length === 1) {
            const room = unlocated[0];
            next[next.indexOf(room)] = { ...room, location };
        } else {
            const name = next.some((room) => roomNameKey(room.name) === key) && suggestion.locationHint
                ? suggestion.name + "（" + suggestion.locationHint + "）" : suggestion.name;
            next.push({ id: nanoid(), name, type: suggestion.type, location });
        }
    }
    return next;
}

export async function scanCadRooms(
    drawing: ProjectCadDrawing & { registration: CadFloorPlanRegistration }, floorPlan: Blob | undefined,
    rooms: InteriorWorkflowRoom[], links: CadRoomLink[], signal: AbortSignal,
    report: (status: string) => void, previous?: CadRoomScan,
) {
    const { registration } = drawing;
    const transform = cadFloorPlanTransform(registration);
    const floorPlanId = registration.floorPlanId;
    const toPixels = ({ x, y }: RoomPoint) => ({ x: x * registration.width, y: y * registration.height });
    const source = await readProjectCadPlanSource(drawing);
    signal.throwIfAborted();
    report("正在定位 CAD 房名和房间边界…");
    const labels = roomLabels(source, registration);
    const { outlines } = cadRoomSourceGeometry(source);
    const boundaries = new Map(outlines.flatMap((outline) => outline.closed && outline.source && !outline.blockId
        ? [[outline.source.handle, outline] as const] : []));
    const locations: CadScannedRoom[] = rooms.map(({ id, name, type, location }) => {
        const boundary = links.find((link) => link.roomId === id && link.role === "boundary");
        const points = boundary && normalizeRoomPolygon(boundaries.get(boundary.handle.toUpperCase())?.points.map(transform.toImage));
        return { id, name, type, location: points ? { floorPlanId, origin: "cad", points }
            : isRoomLocationValid(location, floorPlanId) ? location : undefined };
    });
    const namedCadRooms = [...boundaries.values()].flatMap(({ layer, points }): InteriorRoomSuggestion[] => {
        if (!/^(?:\d+[-_])?(?:A[-_])?(?:ROOM(?:[-_]?(?:BOUNDARY|SPACE))?|房间(?:边界|轮廓)?|空间边界)$/i.test(layer.trim())) return [];
        const polygon = normalizeRoomPolygon(points.map(transform.toImage));
        if (!polygon) return [];
        const inside = labels.filter(({ cad }) => pointInPlanPolygon(cad, points));
        return inside.length === 1 ? [{ name: inside[0].name, type: cadRoomType(inside[0].name), brief: "", points: polygon }] : [];
    });
    const linkedBoundaries = new Set(links.filter(({ role }) => role === "boundary").map(({ roomId }) => roomId));
    const refreshableCadRooms = new Set(locations.filter(({ id, location }) => location?.origin === "cad" && !linkedBoundaries.has(id)).map(({ id }) => id));
    let detected = mergeRoomRanges(locations, namedCadRooms, floorPlanId, "cad", refreshableCadRooms);
    const unit = dxfUnitMillimeters(source.header?.["$INSUNITS"]);
    if (unit !== undefined) {
        const labelsInCad = labels.map(({ name, cad }) => ({ name, point: cad }));
        const dividers = drawing.floorPlanCrop?.dividers ?? [];
        const wallFills = outlines.filter((outline) => outline.source?.type === "HATCH" && /^FC[-_]深灰填充$/i.test(outline.layer));
        const hasLegacyWallFills = wallFills.length >= 2 && labels.some(({ layer }) => /^FF[-_]TEXT$/i.test(layer));
        const defaultLayerStrokes = new Set<string>();
        const roots = new Map(source.entities.flatMap((entity) => {
            const handle: unknown = entity.handle;
            if (typeof handle !== "string") return [];
            const key = handle.toUpperCase();
            if (hasLegacyWallFills && entity.layer === "0" && (entity.type === "LINE" || entity.type === "LWPOLYLINE" || entity.type === "POLYLINE")
                && (entity.colorIndex === undefined || [0, 4, 144, 251, 256].includes(entity.colorIndex))) defaultLayerStrokes.add(key);
            return [[key, entity.layer ?? "0"] as const];
        }));
        const suggestions = (candidates: ReturnType<typeof traceCadRooms>) => candidates.flatMap(({ name, points }): InteriorRoomSuggestion[] => {
            const polygon = normalizeRoomPolygon(points.map(transform.toImage));
            return polygon ? [{ name, type: cadRoomType(name), brief: "", points: polygon }] : [];
        });
        detected = mergeRoomRanges(detected, suggestions(cadEnclosedRooms(outlines, roots, labelsInCad, unit, dividers)), floorPlanId, "cad", refreshableCadRooms);
        const locatedPolygons = detected.flatMap(({ location }) => location ? [location.points.map(toPixels)] : []);
        const needsRange = labels.some(({ point }) => !locatedPolygons.some((polygon) => pointInPlanPolygon(toPixels(point), polygon)));
        if (needsRange && (drawing.floorPlanCrop?.sourceHandles || outlines.length < 4000)) {
            const inferred = traceCadRooms(outlines, labelsInCad, unit, dividers, defaultLayerStrokes);
            const openRooms = cadOpenRoomBays(outlines, labelsInCad, unit).filter(({ name }) => !inferred.some((room) => room.name === name));
            detected = mergeRoomRanges(detected, suggestions([...inferred, ...openRooms]), floorPlanId, "cad", refreshableCadRooms, true);
        }
    }
    let detectionIssue: string | undefined;
    report(floorPlan ? "正在划分整套户型的房间…" : "正在读取本版户型的 CAD 房名和边界…");
    if (floorPlan) {
        try {
            const imageDataUrl = await roomDetectionImage(floorPlan, labels);
            const suggestions = await detectInteriorRooms({
                imageDataUrl, source: "cad", cadLabels: labels.map(({ name, point }) => ({ name, point })),
            }, AbortSignal.any([signal, AbortSignal.timeout(110_000)]));
            detected = mergeRoomRanges(detected, suggestions, floorPlanId, "ai");
            if (suggestions.some(({ points }) => !points)) detectionIssue = "部分房间未返回有效范围。";
        } catch (cause) {
            signal.throwIfAborted();
            detectionIssue = cause instanceof Error && cause.name !== "TimeoutError"
                ? "全屋划分未完成 · " + cause.message : "全屋房间划分超时。已读取的 CAD 房名和房间数据仍可查看。";
        }
    }
    const roomPolygons = detected.flatMap(({ location }) => location ? [location.points.map(toPixels)] : []);
    const unmatched = labels.filter(({ point }) => !roomPolygons.some((polygon) => pointInPlanPolygon(toPixels(point), polygon)));
    const labelsWithoutRange = [...new Set(unmatched.map(({ name }) => name))];
    const labelIds = new Set<string>();
    for (const { name, point } of unmatched) {
        const existing = detected.find((room) => !room.location && !labelIds.has(room.id) && roomNameKey(room.name) === roomNameKey(name));
        if (existing) {
            existing.labelPoint = point;
            labelIds.add(existing.id);
        } else {
            const saved = previous?.rooms.find((room) => !room.location && !labelIds.has(room.id)
                && room.name === name && room.labelPoint && point.x === room.labelPoint.x && point.y === room.labelPoint.y);
            const id = saved?.id ?? nanoid();
            detected.push({ id, name, type: cadRoomType(name), labelPoint: point });
            labelIds.add(id);
        }
    }
    if (!detected.some(({ location }) => location) && !labelsWithoutRange.length) {
        throw new Error(detectionIssue ?? "没有识别到可用于读取图元的房间范围。");
    }

    const measured = new Map<string, Awaited<ReturnType<typeof readCadRoomLinework>>>();
    const structured = new Map<string, Awaited<ReturnType<typeof readCadRoomStructure>>>();
    const details = new Map<string, CadRoomScanDetails>();
    const furnitureByRoom = new Map<string, CadFurnitureLink[]>();
    const furnitureMeasurements = new Map<string, Awaited<ReturnType<typeof recognizeCadRoomFurniture>>["measurements"]>();
    const notices = new Map<string, string>();
    const located = detected.filter((room): room is CadScannedRoom & { location: RoomLocation } => !!room.location);
    let completed = 0;
    report("正在读取各房间的 CAD 图元（0/" + located.length + "）…");
    for (let index = 0; index < located.length; index += 3) {
        const results = await Promise.allSettled(located.slice(index, index + 3).map(async (room) => {
            try {
                const linework = await readCadRoomLinework(drawing, room.location, registration, signal);
                measured.set(room.id, linework);
                if (links.some((link) => link.roomId === room.id && link.role !== "boundary")) {
                    try { structured.set(room.id, await readCadRoomStructure(drawing, room.id, room.location, registration, signal)); }
                    catch { signal.throwIfAborted(); }
                }
                if (!floorPlan) return;
                const compositeBlocks = new Set(linework.overlappingCircles.flatMap(({ handle, rootHandle }) =>
                    handle !== rootHandle ? [rootHandle] : []));
                const recognition = await recognizeCadRoomFurniture(source, registration, { ...room, brief: "", referenceAssetIds: [] },
                    links, AbortSignal.any([signal, AbortSignal.timeout(35_000)]), compositeBlocks);
                const separateCircles = new Set(linework.overlappingCircles.map(({ handle }) => handle));
                const furniture = recognition.furniture.filter((link) =>
                    cadRoomLinkSources(link).filter(({ handle }) => separateCircles.has(handle.toUpperCase())).length <= 1);
                furnitureByRoom.set(room.id, furniture);
                furnitureMeasurements.set(room.id, recognition.measurements);
                const skipped = recognition.skipped + recognition.furniture.length - furniture.length;
                if (skipped) notices.set(room.id, "有 " + skipped + " 条 AI 结果缺少有效 CAD 对应或与独立轮廓冲突。");
            } catch (cause) {
                signal.throwIfAborted();
                notices.set(room.id, cause instanceof Error && cause.name !== "TimeoutError" ? cause.message : "家具 AI 识别超时。");
            } finally {
                completed++;
                report("正在读取各房间的 CAD 图元（" + completed + "/" + located.length + "）…");
            }
        }));
        signal.throwIfAborted();
        for (const result of results) if (result.status === "rejected") throw result.reason;
    }

    const claimedBy = new Map<string, Set<string>>();
    for (const [roomId, furniture] of furnitureByRoom) for (const link of furniture) {
        for (const { handle } of cadRoomLinkSources(link)) {
            const key = handle.toUpperCase();
            const owners = claimedBy.get(key) ?? new Set<string>();
            owners.add(roomId);
            claimedBy.set(key, owners);
        }
    }
    const additions = [...furnitureByRoom.values()].flat().filter((link) =>
        cadRoomLinkSources(link).every(({ handle }) => claimedBy.get(handle.toUpperCase())?.size === 1));
    const addedHandles = new Set(additions.flatMap(cadRoomLinkSources).map(({ handle }) => handle.toUpperCase()));
    const { width, height } = registration;
    for (const room of detected) {
        const linework = measured.get(room.id);
        const known = structured.get(room.id);
        const issue = notices.get(room.id);
        if (!room.location || !linework) {
            details.set(room.id, { summary: room.location ? "线稿读取失败" : "房间范围未识别", details: issue ? [issue] : [] });
            continue;
        }
        const bounds = roomLocationBounds(room.location);
        const { coordinateScale, coordinateUnit } = linework;
        const horizontal = Math.round((bounds.right - bounds.left) * width * coordinateScale);
        const vertical = Math.round((bounds.bottom - bounds.top) * height * coordinateScale);
        const rawFurniture = linework.furniture.filter(({ rootHandle }) => !addedHandles.has(rootHandle.toUpperCase()));
        const newFurniture = additions.filter(({ roomId }) => roomId === room.id);
        const knownFurniture = known?.layout.entities.filter((entity): entity is PlanFurniture => entity.kind === "furniture") ?? [];
        const proposed = furnitureByRoom.get(room.id)?.length ?? 0;
        const building = [["墙", linework.structure.wall], ["门", linework.structure.door], ["窗", linework.structure.window]] as const;
        details.set(room.id, {
            summary: (room.location.approximate ? "推算范围 · " : "") + horizontal + " × " + vertical + " " + coordinateUnit + " · 已关联家具 " + (newFurniture.length + knownFurniture.length)
                + " · 直接读取轮廓 " + rawFurniture.length,
            details: [
                "模型空间轮廓（原图单位） " + room.location.points.map((point) => {
                    const { x, y } = transform.toCad(point);
                    return "(" + x.toFixed(3) + ", " + y.toFixed(3) + ")";
                }).join(" → "),
                "局部图元 " + linework.outlineCount + " 条。以下平面坐标以户型底图左上为原点，X 向右、Y 向下。",
                ...(linework.dividerHint ? [linework.dividerHint] : []),
                ...(known ? planStructurePrompt(known.layout.entities, known.unit).split("\n").filter(Boolean) : []),
                ...building.flatMap(([name, items]) => [
                    name + "图层候选 " + items.size + " 个",
                    ...[...items].sort((a, b) => b[1].length - a[1].length).slice(0, 4).map(([handle, { start, end, length }]) =>
                        name + "层图元 " + handle + " · " + planPositionMm(start, coordinateScale) + " → "
                        + planPositionMm(end, coordinateScale) + " · 可见线长 " + Math.round(length) + " " + coordinateUnit),
                ]),
                ...knownFurniture.map((item) => item.name + " · 中心 " + planPositionMm(item.center, known!.unit)
                    + " · " + Math.round(item.widthMm) + " × " + Math.round(item.depthMm) + " mm"),
                ...newFurniture.map((link) => {
                    const furniture = furnitureMeasurements.get(room.id)?.get(link.handle);
                    return (furniture?.name || link.name || "家具") + " · 图元 "
                        + cadRoomLinkSources(link).map(({ handle }) => handle).join("、")
                        + (furniture ? " · 中心 " + planPositionMm(furniture.center, coordinateScale) + " · "
                            + Math.round(furniture.widthMm) + " × " + Math.round(furniture.depthMm) + " mm"
                            + (furniture.frontUnknown ? "" : " · 正面旋转 " + Math.round(furniture.angle) + "°（0° 朝图纸下方）") : "");
                }),
                ...rawFurniture.map(({ category, center, width: w, depth, handle, diameterMm }) => category + " · 图元 " + handle + " · 中心 "
                    + planPositionMm(center, coordinateScale) + " · " + (diameterMm !== undefined ? "直径 " + Math.round(diameterMm) + " mm"
                        : Math.round(w) + " × " + Math.round(depth) + " " + coordinateUnit)),
                ...(proposed > newFurniture.length ? ["跨房间重复命中的家具图元已跳过。"] : []),
                ...(issue ? [issue] : []),
            ],
        });
    }
    const scan: CadRoomScan = {
        id: nanoid(), rooms: detected.map((room) => ({ ...room, data: details.get(room.id) })),
        issue: detectionIssue, labelsWithoutRange,
    };
    return { scan, additions };
}
