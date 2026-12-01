import polygonClipping, { type Polygon } from "polygon-clipping";
import type { IInsertEntity } from "dxf-parser";
import { cadFloorPlanTransform } from "./cad-floor-plan-registration";
import { cadPlacedFurniture } from "./cad-room-furniture";
import { cadRoomLinkSources, type CadRoomLink } from "./cad-room-links";
import { dxfUnitMillimeters, readTextDxf, type DxfOutline, type DxfPoint } from "./dxf-floor-plan";
import { collectDxfOutlines } from "./dxf-floor-plan-geometry";
import { cadBlockOpeningOnWall, cadDoorGapAtWallEnd, cadOpeningOnWall, openingArcsFromDxf, type CadGuide } from "./floor-plan-editor/cad-opening";
import { cadGapBetweenWalls, cadGeometryToleranceMm, wallBetweenCadEdges, wallSegmentsFromDxf, type CadWallSegment } from "./floor-plan-editor/cad-wall";
import { openingError, openingToleranceMm, planDistance, planInterpolate, pointInPlanPolygon, projectToSegment, wallFootprint, wallOpenings, type FloorPlanLayout, type PlanOpening, type PlanWall } from "./floor-plan-editor/layout";
import type { ProjectCadDrawing } from "./project-cad-drawing";
import { roomLabelPoint, type RoomLocation } from "./room-location";

let parsedCad: { revision: string; drawing: ReturnType<typeof readTextDxf> } | undefined;
let scopedCad: { key: string; drawing: Awaited<ReturnType<typeof readTextDxf>> } | undefined;

export function readProjectCadSource({ revision, dxf }: ProjectCadDrawing) {
    if (parsedCad?.revision === revision) return parsedCad.drawing;
    const reading = readTextDxf(dxf);
    parsedCad = { revision, drawing: reading };
    void reading.catch(() => { if (parsedCad?.drawing === reading) parsedCad = undefined; });
    return reading;
}

export async function readProjectCadPlanSource(drawing: ProjectCadDrawing) {
    const source = await readProjectCadSource(drawing);
    const sourceHandles = drawing.floorPlanCrop?.sourceHandles;
    if (!sourceHandles) return source;
    const key = drawing.revision + ":" + (drawing.floorPlanCrop?.id ?? "legacy");
    if (scopedCad?.key === key) return scopedCad.drawing;
    const retained = new Set(sourceHandles.map((handle) => handle.toUpperCase()));
    const allowedLayers = drawing.floorPlanCrop?.sourceLayers;
    const allowed = allowedLayers && new Set(allowedLayers.map((name) => name.toUpperCase()));
    const tables = allowed && source.tables?.layer ? {
        ...source.tables, layer: {
            ...source.tables.layer,
            layers: Object.fromEntries(Object.entries(source.tables.layer.layers).map(([name, layer]) => [
                name, { ...layer, visible: allowed.has(name.toUpperCase()), frozen: !allowed.has(name.toUpperCase()) },
            ])),
        },
    } : source.tables;
    const selected = {
        ...source,
        tables,
        entities: (source.entities ?? []).filter((entity) => {
            const handle: unknown = entity.handle;
            return typeof handle === "string" && retained.has(handle.toUpperCase());
        }),
    };
    scopedCad = { key, drawing: selected };
    return selected;
}

function pairRoomWalls(segments: CadWallSegment[], roomCenter: DxfPoint, unit: number) {
    type WallBody = Pick<PlanWall, "start" | "end" | "thicknessMm">;
    const walls: PlanWall[] = [];
    const used = new Set<number>();
    const fits = (wall: WallBody) => wall.thicknessMm < planDistance(wall.start, wall.end) * unit
        && !pointInPlanPolygon(roomCenter, wallFootprint(wall.start, wall.end, wall.thicknessMm / unit));
    const append = (wall: WallBody, id: string) => walls.push({ ...wall, kind: "wall", id: `cad-wall-${id}` });
    function pairSingleEdges(pairing: "aligned" | "shared-end") {
        const nearest = segments.map((first, index) => {
            if (used.has(index)) return;
            const [best, next] = segments.flatMap((second, other) => {
                if (other === index || used.has(other)) return [];
                const wall = wallBetweenCadEdges(first, second, unit, pairing);
                return wall && fits(wall) ? [{ wall, other }] : [];
            }).sort((a, b) => a.wall.thicknessMm - b.wall.thicknessMm);
            return best && (!next || next.wall.thicknessMm - best.wall.thicknessMm > openingToleranceMm) ? best : undefined;
        });
        for (const [index, match] of nearest.entries()) {
            if (!match || match.other <= index || nearest[match.other]?.other !== index) continue;
            used.add(index);
            used.add(match.other);
            append(match.wall, String(index));
        }
    }

    pairSingleEdges("aligned");
    const chains = segments.flatMap((edge, index) => {
        if (used.has(index)) return [];
        const lengthMm = planDistance(edge.start, edge.end) * unit;
        const parts = segments.flatMap((segment, other) => {
            if (other === index || used.has(other)) return [];
            const wall = wallBetweenCadEdges(edge, segment, unit, "contained");
            if (!wall || !fits(wall)) return [];
            const start = projectToSegment(wall.start, edge.start, edge.end).fraction * lengthMm;
            const end = projectToSegment(wall.end, edge.start, edge.end).fraction * lengthMm;
            const side = Math.sign((edge.end.x - edge.start.x) * (wall.start.y - edge.start.y)
                - (edge.end.y - edge.start.y) * (wall.start.x - edge.start.x));
            return [{ wall, other, start, end, side }];
        });
        return [-1, 1].flatMap((side) => {
            const run = parts.filter((part) => part.side === side).sort((a, b) => a.start - b.start);
            // Multiple edges must partition the same side. A competing overlap or
            // a missing interval has no reliable one-to-many correspondence.
            if (run.length < 2 || run.slice(1).some((part, i) =>
                Math.abs(part.start - run[i].end) > cadGeometryToleranceMm)) return [];
            return [{ index, run }];
        });
    });
    const claims = new Map<number, number>();
    for (const { index, run } of chains) for (const edge of [index, ...run.map(({ other }) => other)]) {
        claims.set(edge, (claims.get(edge) ?? 0) + 1);
    }
    for (const { index, run } of chains) {
        if ([index, ...run.map(({ other }) => other)].some((edge) => claims.get(edge) !== 1)) continue;
        used.add(index);
        for (const { wall, other } of run) {
            used.add(other);
            append(wall, `${index}-${other}`);
        }
    }
    pairSingleEdges("shared-end");
    return { walls, used };
}

function cadWallFootprint(wall: PlanWall, unit: number): Polygon {
    return [wallFootprint(wall.start, wall.end, wall.thicknessMm / unit).map(({ x, y }) => [x, y])];
}

function gapOverlapsCadWall(gap: PlanWall, footprints: Polygon[], unit: number) {
    // Ignore boundary contact, while excluding openings that would cut a different wall.
    const inset = Math.min(openingToleranceMm / (planDistance(gap.start, gap.end) * unit), 0.25);
    const interior = cadWallFootprint({ ...gap,
        start: planInterpolate(gap.start, gap.end, inset), end: planInterpolate(gap.start, gap.end, 1 - inset),
        thicknessMm: gap.thicknessMm - 2 * openingToleranceMm,
    }, unit);
    return footprints.some((other) => polygonClipping.intersection(interior, other).length);
}

function cadWallGaps(walls: PlanWall[], footprints: Polygon[], unit: number) {
    const gaps: PlanWall[] = [];
    for (const [index, first] of walls.entries()) for (let next = index + 1; next < walls.length; next++) {
        const gap = cadGapBetweenWalls(first, walls[next], unit);
        if (!gap) continue;
        if (!gapOverlapsCadWall(gap, footprints.filter((_, wallIndex) => wallIndex !== index && wallIndex !== next), unit)) gaps.push(gap);
    }
    return gaps;
}

function resolveOpenings(walls: PlanWall[], groups: Map<CadRoomLink, DxfOutline[]>, project: (point: DxfPoint) => DxfPoint, unit: number) {
    if (![...groups.keys()].some(({ role }) => role === "door" || role === "window")) return [];
    const footprints = walls.map((wall) => cadWallFootprint(wall, unit));
    const gaps = cadWallGaps(walls, footprints, unit);
    const gapsById = new Map(gaps.map((wall) => [wall.id, wall]));
    const hosts = [...walls, ...gaps];
    const hostsById = new Map(hosts.map((wall) => [wall.id, wall]));
    const openings: PlanOpening[] = [];
    const fitOpening = (wall: PlanWall, opening: Omit<PlanOpening, "id"> | undefined): PlanOpening[] => {
        if (!opening) return [];
        const result = { ...opening, id: "" };
        if (gapsById.has(wall.id)) {
            const widthMm = planDistance(wall.start, wall.end) * unit;
            if (Math.abs(opening.offsetMm) > cadGeometryToleranceMm
                || Math.abs(opening.offsetMm + opening.widthMm - widthMm) > cadGeometryToleranceMm) return [];
            return [{ ...result, offsetMm: 0, widthMm }];
        }
        return openingError(wall, [result], unit) ? [] : [result];
    };
    const matchWall = (guides: CadGuide[], kind: "door" | "window", candidates = hosts) =>
        candidates.flatMap((wall) => fitOpening(wall, cadOpeningOnWall(guides, kind, wall, unit)));
    const unresolved = { door: [] as CadGuide[], window: [] as CadGuide[] };
    const wallEndDoors = new Map<string, PlanWall>();
    const addOpening = (options: PlanOpening[], handle: string) => {
        const first = options[0];
        if (!first || options.some((other) => other.wallId !== first.wallId || other.hinge !== first.hinge || other.swing !== first.swing
            || Math.abs(other.offsetMm - first.offsetMm) > openingToleranceMm || Math.abs(other.widthMm - first.widthMm) > openingToleranceMm)) return false;
        const duplicate = openings.find((other) => other.wallId === first.wallId && other.kind === first.kind
            && Math.abs(other.offsetMm - first.offsetMm) <= openingToleranceMm && Math.abs(other.widthMm - first.widthMm) <= openingToleranceMm);
        if (duplicate) return duplicate.hinge === first.hinge && duplicate.swing === first.swing;
        const wall = hostsById.get(first.wallId)!;
        const opening = { ...first, id: `cad-opening-${handle}` };
        if (openingError(wall, wallOpenings(wall, [...openings, opening]), unit)) return false;
        openings.push(opening);
        return true;
    };
    for (const [link, outlines] of groups) {
        const role = link.role;
        if (role !== "door" && role !== "window") continue;
        const lines = wallSegmentsFromDxf(outlines, project, unit);
        const arcs = role === "door" ? openingArcsFromDxf(outlines, project) : [];
        if (link.type === "INSERT") {
            if (new Set(outlines.map(({ blockId }) => blockId)).size > 1) throw new Error(`门窗图元 ${link.handle} 包含多个阵列实例，无法确定单个洞口。`);
            const frames = hosts.flatMap((wall) => fitOpening(wall, cadBlockOpeningOnWall(lines, arcs, role, wall, unit, gapsById.has(wall.id))));
            if (frames.length) {
                if (!addOpening(frames, link.handle)) throw new Error(`门窗块 ${link.handle} 的框线对应多个洞口或与其他洞口重叠。`);
                continue;
            }
        }
        const arcSpans = arcs.flatMap((arc) => matchWall([arc], role));
        const lineSpans = arcSpans.length ? [] : lines.flatMap((line) => matchWall([line], role));
        const spans = arcSpans.length ? arcSpans : lineSpans.length ? lineSpans
            : lines.length === 2 ? matchWall(lines, role) : [];
        if (addOpening(spans, link.handle)) continue;
        if (!spans.length && lines.length === 1 && !arcs.length) {
            unresolved[role].push(lines[0]);
            continue;
        }
        throw new Error(`门窗图元 ${link.handle} 无法唯一匹配墙段或墙线断口。`);
    }
    for (const role of ["door", "window"] as const) {
        const lines = unresolved[role];
        if (!lines.length) continue;
        const pairs = lines.flatMap((first, index) => lines.slice(index + 1).flatMap((second, offset) => {
            const options = matchWall([first, second], role, gaps);
            if (!options.length && role === "door") {
                const supported = walls.flatMap((wall) => {
                    const gap = cadDoorGapAtWallEnd(wall, first, second, unit);
                    return gap && !gapOverlapsCadWall(gap, footprints, unit) ? [gap] : [];
                });
                for (const gap of supported) {
                    wallEndDoors.set(gap.id, gap);
                    hostsById.set(gap.id, gap);
                    options.push({ id: "", kind: "door", wallId: gap.id, offsetMm: 0, widthMm: planDistance(gap.start, gap.end) * unit,
                        hinge: "start", swing: 1, swingUnknown: true });
                }
            }
            return options.length ? [{ index, other: index + offset + 1, options }] : [];
        }));
        const used = new Set<number>();
        for (const { index, other, options } of pairs) {
            if (used.has(index) || used.has(other) || !addOpening(options, lines[index].id)) {
                throw new Error("门窗端线与多个墙线断口匹配，请核对关联图元。");
            }
            used.add(index);
            used.add(other);
        }
        const remaining = lines.filter((_, index) => !used.has(index));
        if (remaining.length && (remaining.length !== 2 || !addOpening(matchWall(remaining, role, walls), remaining[0].id))) {
            throw new Error("门窗端线无法唯一配对到同一墙段或断口。");
        }
    }
    const matchedGaps = new Set(openings.map(({ wallId }) => wallId));
    return [...[...gaps, ...wallEndDoors.values()].filter(({ id }) => matchedGaps.has(id)), ...openings];
}

export async function readCadRoomStructure(drawing: ProjectCadDrawing, roomId: string, location: RoomLocation,
    image: { width: number; height: number }, signal: AbortSignal): Promise<{ layout: FloorPlanLayout; unit: number }> {
    const { registration, revision } = drawing;
    if (!registration || location.floorPlanId !== registration.floorPlanId
        || image.width !== registration.width || image.height !== registration.height) throw new Error("户型图尺寸或来源已变化，请重新配准。");
    signal.throwIfAborted();
    const links = drawing.roomLinks?.filter((link) => link.roomId === roomId && link.role !== "boundary") ?? [];
    const source = await readProjectCadPlanSource(drawing);
    signal.throwIfAborted();
    const mmPerUnit = dxfUnitMillimeters(source.header?.["$INSUNITS"]);
    if (!mmPerUnit) throw new Error("图纸未设置可识别的长度单位。");
    const { toImage } = cadFloorPlanTransform(registration);
    const project = (point: DxfPoint) => {
        const { x, y } = toImage(point);
        return { x: x * image.width, y: y * image.height };
    };
    const [first, second] = registration.points;
    const start = project(first.cad), end = project(second.cad);
    const distanceMm = planDistance(first.cad, second.cad) * mmPerUnit;
    const unit = distanceMm / planDistance(start, end);
    if (!Number.isFinite(unit) || unit <= 0) throw new Error("CAD 配准比例无效。");
    const calibration = { start, end, distanceMm };
    if (!links.length) return { layout: { floorPlanId: location.floorPlanId, revision, calibration, entities: [] }, unit };

    // Expand only the entities explicitly associated with this room, including their block contents.
    const associations = new Map(links.flatMap((link) => cadRoomLinkSources(link)
        .map(({ handle, type }) => [handle.toUpperCase(), { link, type }] as const)));
    const roots = new Map((source.entities ?? []).flatMap((entity) => {
        const handle: unknown = entity.handle;
        const key = typeof handle === "string" ? handle.toUpperCase() : undefined;
        return key && associations.get(key)?.type === entity.type ? [[key, entity] as const] : [];
    }));
    const { outlines } = collectDxfOutlines({ ...source, entities: [...roots.values()] });
    const groups = new Map<CadRoomLink, DxfOutline[]>(links.map((link) => [link, []]));
    const readHandles = new Set<string>();
    for (const outline of outlines) {
        const handle = outline.source?.within?.[0]?.handle ?? outline.source?.handle;
        if (!handle) continue;
        const association = associations.get(handle);
        if (!association) continue;
        groups.get(association.link)?.push(outline);
        readHandles.add(handle);
    }
    if (readHandles.size !== associations.size) throw new Error("部分关联图元缺失、隐藏或无法展开，请在 CAD 图纸中核对。");
    const roomPolygon = location.points.map(({ x, y }) => ({ x: x * image.width, y: y * image.height }));
    const furniture = [...groups].flatMap(([link, geometry]) => {
        if (link.role !== "furniture") return [];
        const insert = link.type === "INSERT" ? roots.get(link.handle.toUpperCase()) as IInsertEntity : undefined;
        const entity = cadPlacedFurniture(link, insert, geometry, project, unit);
        if (!pointInPlanPolygon(entity.center, roomPolygon)) {
            throw new Error(`家具 ${link.name ?? link.handle} 的中心在房间范围外，请核对配准、选区或家具归属。`);
        }
        return [entity];
    });
    const wallGroups = [...groups].filter(([{ role }]) => role === "wall").map(([, geometry]) => wallSegmentsFromDxf(geometry, project, unit));
    if (wallGroups.some((guides) => !guides.length)) throw new Error("部分关联墙体缺少可用的直线边。");
    const segments = wallSegmentsFromDxf([...groups].flatMap(([{ role }, geometry]) => role === "wall" ? geometry : []), project, unit);
    const anchor = roomLabelPoint(location.points);
    const roomCenter = { x: anchor.x * image.width, y: anchor.y * image.height };
    const { walls, used } = pairRoomWalls(segments, roomCenter, unit);
    // The end caps of a rectangular outline are already covered by its paired sides.
    const hasUnpairedEdge = segments.some(({ start, end }, index) => !used.has(index) && !walls.some((wall) =>
        [start, end].every((point) => planDistance(point, projectToSegment(point, wall.start, wall.end).point) * unit
            <= wall.thicknessMm / 2 + openingToleranceMm)));
    const needsWalls = !furniture.length || [...groups.keys()].some(({ role }) => role !== "furniture");
    if ((needsWalls && !walls.length) || hasUnpairedEdge) throw new Error("墙体边线无法唯一配对。请选择墙段两侧的平行边线，分段一侧请选齐相接的各段。");
    const openingEntities = resolveOpenings(walls, groups, project, unit);
    return { layout: { floorPlanId: location.floorPlanId, revision, calibration, entities: [...walls, ...openingEntities, ...furniture] }, unit };
}
