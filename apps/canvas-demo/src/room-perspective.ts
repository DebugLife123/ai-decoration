import type { RoomCamera, RoomLocation, RoomPoint } from "./room-location";

const boundaryKinds = ["wall", "window", "glazing", "door", "open"] as const;
const furnitureKinds = ["sofa", "chair", "bed", "table", "tv", "low-cabinet", "tall-cabinet", "rug", "other"] as const;
type BoundaryKind = typeof boundaryKinds[number];
type FurnitureKind = typeof furnitureKinds[number];
type FurnitureFootprint = [RoomPoint, RoomPoint, RoomPoint, RoomPoint];
import { roomCameraLens } from "./room-camera-frame";

export const roomPerspectiveVersion = 2;
export type RoomPerspective = {
    boundaries: Array<{ kind: BoundaryKind; from: RoomPoint; to: RoomPoint }>;
    furniture: Array<{ kind: FurnitureKind; footprint: FurnitureFootprint; facing?: RoomPoint; againstWall?: boolean }>;
};

function readPlanPoint(raw: unknown): RoomPoint | undefined {
    if (!raw || typeof raw !== "object") return;
    const { x, y } = raw as Partial<RoomPoint>;
    if (typeof x === "number" && typeof y === "number" && x >= 0 && x <= 1 && y >= 0 && y <= 1) return { x, y };
}

export function normalizeRoomPerspective(value: unknown): RoomPerspective | null {
    if (!value || typeof value !== "object") return null;
    const raw = value as Partial<RoomPerspective>;
    if (!Array.isArray(raw.boundaries) || !Array.isArray(raw.furniture)) return null;
    const boundaries = raw.boundaries.flatMap((entry) => {
        const from = readPlanPoint(entry?.from), to = readPlanPoint(entry?.to);
        if (!from || !to || !boundaryKinds.includes(entry.kind) || (from.x === to.x && from.y === to.y)) return [];
        return [{ kind: entry.kind, from, to }];
    });
    if (!boundaries.some(({ kind }) => kind !== "open")) return null;
    const furniture = raw.furniture.flatMap((entry) => {
        if (!furnitureKinds.includes(entry?.kind) || !Array.isArray(entry.footprint) || entry.footprint.length !== 4) return [];
        const footprint = entry.footprint.map(readPlanPoint);
        if (!footprint.every((point) => point !== undefined)) return [];
        const turns = footprint.map((a, index) => {
            const b = footprint[(index + 1) % 4], c = footprint[(index + 2) % 4];
            return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
        });
        if (!turns.every((turn) => turn > 0) && !turns.every((turn) => turn < 0)) return [];
        const facing = readPlanPoint(entry.facing);
        return [{ kind: entry.kind, footprint: footprint as FurnitureFootprint, facing, againstWall: entry.againstWall === true }];
    });
    return { boundaries, furniture };
}

type Vertex = { x: number; z: number; height: number };
type Face = { vertices: Vertex[]; color: string; edge?: string };

function interpolate(from: RoomPoint, to: RoomPoint, at: number): RoomPoint {
    return { x: from.x + (to.x - from.x) * at, y: from.y + (to.y - from.y) * at };
}

function distanceToSegment(point: RoomPoint, from: RoomPoint, to: RoomPoint) {
    const dx = to.x - from.x, dy = to.y - from.y;
    const t = ((point.x - from.x) * dx + (point.y - from.y) * dy) / (dx * dx + dy * dy);
    const closest = interpolate(from, to, Math.min(1, Math.max(0, t)));
    return Math.hypot(point.x - closest.x, point.y - closest.y);
}

function furnitureBack(item: RoomPerspective["furniture"][number], walls: RoomPerspective["boundaries"], planRatio: number) {
    const metric = ({ x, y }: RoomPoint) => ({ x: x * planRatio, y });
    const corners = item.footprint.map(metric);
    const center = interpolate(interpolate(corners[0], corners[1], 0.5), interpolate(corners[2], corners[3], 0.5), 0.5);
    const sides = corners.map((point, index) => {
        const next = corners[(index + 1) % 4];
        return { index, point, next, center: interpolate(point, next, 0.5), length: Math.hypot(point.x - next.x, point.y - next.y) };
    });
    const longest = Math.max(...sides.map(({ length }) => length));
    const shortest = Math.min(...sides.map(({ length }) => length));
    const possible = sides.filter(({ length }) => {
        if (item.kind === "sofa") return length >= (longest + shortest) / 2;
        if (item.kind === "bed") return length <= (longest + shortest) / 2;
        return true;
    });
    const facing = item.facing && metric(item.facing);
    const facingLength = facing && Math.hypot(facing.x - center.x, facing.y - center.y);
    if (item.againstWall && (item.kind === "sofa" || item.kind === "bed")) {
        const distances = possible.map(({ point, next, index }) => ({
            index,
            distance: Math.min(...walls.map(({ from, to }) => {
                const start = metric(from), end = metric(to);
                return Math.max(distanceToSegment(point, start, end), distanceToSegment(next, start, end));
            })),
        })).sort((a, b) => a.distance - b.distance);
        const [closest, second] = distances;
        if (closest && closest.distance < shortest / 2 && closest.distance < (second?.distance ?? Infinity) / 2) return closest.index;
    }
    if (!facing || !facingLength) return;
    // The back is the edge opposite the direction the furniture faces.
    return possible.map((side) => {
        const dx = side.center.x - center.x, dy = side.center.y - center.y;
        const score = (dx * (facing.x - center.x) + dy * (facing.y - center.y)) / (Math.hypot(dx, dy) * facingLength);
        return { index: side.index, score };
    }).sort((a, b) => a.score - b.score).find(({ score }) => score < -0.5)?.index;
}

function clipNear(vertices: Vertex[], near: number) {
    return vertices.flatMap((point, index) => {
        const previous = vertices[(index + vertices.length - 1) % vertices.length];
        if ((point.z >= near) === (previous.z >= near)) return point.z >= near ? [point] : [];
        const t = (near - previous.z) / (point.z - previous.z);
        const intersection = { x: previous.x + t * (point.x - previous.x), z: near, height: previous.height + t * (point.height - previous.height) };
        return point.z >= near ? [intersection, point] : [intersection];
    });
}

const furnitureStyle: Record<FurnitureKind, [height: number, side: string, top: string]> = {
    sofa: [0.46, "#948c82", "#b9afa3"], chair: [0.45, "#a48e70", "#c4af91"],
    bed: [0.55, "#a49d90", "#d6cec1"], table: [0.46, "#ac967a", "#d8bfa0"],
    tv: [1.5, "#384147", "#4a5358"],
    "low-cabinet": [0.54, "#ad9981", "#cebba4"], "tall-cabinet": [2.1, "#cbc4b9", "#e4dcd1"],
    rug: [0.015, "#c5bdb0", "#cfc7ba"], other: [0.53, "#aaa497", "#d7cfc0"],
};

export async function createRoomPerspectiveDraft(url: string, location: RoomLocation, camera: RoomCamera, perspective: RoomPerspective, frame: { width: number; height: number }, signal: AbortSignal) {
    signal.throwIfAborted();
    const image = new Image();
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    const { naturalWidth: planWidth, naturalHeight: planHeight } = image;
    const dx = (camera.end.x - camera.start.x) * planWidth;
    const dy = (camera.end.y - camera.start.y) * planHeight;
    const length = Math.hypot(dx, dy);
    if (!length || !planWidth || !planHeight) return;
    const toCamera = (point: RoomPoint, height: number): Vertex => {
        const x = (point.x - camera.start.x) * planWidth;
        const y = (point.y - camera.start.y) * planHeight;
        return { x: (-x * dy + y * dx) / length, z: (x * dx + y * dy) / length, height };
    };
    const footprint = location.points.map((point) => toCamera(point, 0));
    const widths = footprint.map(({ x }) => x);
    const depths = footprint.map(({ z }) => z);
    const span = Math.min(Math.max(...widths) - Math.min(...widths), Math.max(...depths) - Math.min(...depths));
    if (!Number.isFinite(span) || span <= 0) return;
    // The sketch uses visual proportions. The source plan need not have metric dimensions.
    const unit = span / 4;
    const ceiling = 2.7 * unit;
    const eye = 1.55 * unit;
    const near = unit / 5;
    const { width, height, focal } = roomCameraLens(frame);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return;
    const horizon = 0.49 * canvas.height;
    const draw = ({ vertices, color, edge }: Face) => {
        if (vertices.length < 3) return;
        context.beginPath();
        vertices.forEach(({ x, height, z }, index) => {
            const px = canvas.width / 2 + focal * x / z;
            const py = horizon + focal * (eye - height) / z;
            if (index === 0) context.moveTo(px, py);
            else context.lineTo(px, py);
        });
        context.closePath();
        context.fillStyle = color;
        context.fill();
        if (edge) { context.strokeStyle = edge; context.lineWidth = 2; context.stroke(); }
    };
    const faces: Face[] = [];
    const add = (vertices: Vertex[], color: string, edge?: string) => {
        const clipped = clipNear(vertices, near);
        if (clipped.length >= 3) faces.push({ vertices: clipped, color, edge });
    };
    const panel = (from: RoomPoint, to: RoomPoint, low: number, high: number, fill: string, edge = "#88877e") =>
        add([toCamera(from, low), toCamera(to, low), toCamera(to, high), toCamera(from, high)], fill, edge);
    for (const { from, to, kind } of perspective.boundaries) {
        if (kind === "open") continue;
        const start = toCamera(from, 0), end = toCamera(to, 0);
        const sideWall = Math.abs(end.z - start.z) > Math.abs(end.x - start.x);
        const wall = sideWall ? (start.x + end.x < 0 ? "#dedad1" : "#e9e4db") : "#f3f0e8";
        if (kind === "wall") panel(from, to, 0, ceiling, wall);
        else {
            const sill = kind === "window" ? 0.85 * unit : 0;
            const lintel = 2.2 * unit;
            if (sill) panel(from, to, 0, sill, wall);
            if (kind !== "door") {
                panel(from, interpolate(from, to, 0.5), sill, lintel, "#c8dce0", "#657d83");
                panel(interpolate(from, to, 0.5), to, sill, lintel, "#bfd7dd", "#657d83");
            }
            panel(from, to, lintel, ceiling, wall);
        }
    }
    const projectX = ({ x, z }: Vertex) => focal * x / z;
    if (!faces.some(({ vertices }) => vertices.some(({ z }) => z > near)
        && Math.min(...vertices.map(projectX)) < canvas.width / 2
        && Math.max(...vertices.map(projectX)) > -canvas.width / 2)) return;
    context.fillStyle = "#f2efe8";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#ded4c4";
    context.fillRect(0, horizon, canvas.width, canvas.height - horizon);
    const drawFaces = () => {
        const meanDepth = ({ vertices }: Face) => vertices.reduce((sum, { z }) => sum + z, 0) / vertices.length;
        for (const face of faces.sort((a, b) => meanDepth(b) - meanDepth(a))) draw(face);
        faces.length = 0;
    };
    drawFaces();
    const box = (points: FurnitureFootprint, low: number, high: number, side: string, top: string) => {
        const bottom = points.map((point) => toCamera(point, low));
        const upper = points.map((point) => toCamera(point, high));
        const winding = bottom.reduce((sum, point, index) => {
            const next = bottom[(index + 1) % points.length];
            return sum + point.x * next.z - next.x * point.z;
        }, 0);
        bottom.forEach((point, index) => {
            const next = (index + 1) % points.length;
            const end = bottom[next];
            if ((point.x * end.z - end.x * point.z) * winding < 0) add([point, end, upper[next], upper[index]], side, "#827b70");
        });
        if (high < eye) add(upper, top, "#827b70");
    };
    const walls = perspective.boundaries.filter(({ kind }) => kind === "wall");
    for (const furniture of perspective.furniture) {
        const { kind, footprint: points } = furniture;
        const [height, side, top] = furnitureStyle[kind];
        const hasBack = kind === "sofa" || kind === "chair" || kind === "bed";
        const back = hasBack ? furnitureBack(furniture, walls, planWidth / planHeight) : undefined;
        if (hasBack && back === undefined) continue;
        const ordered = (back === undefined ? points : [...points.slice(back), ...points.slice(0, back)]) as FurnitureFootprint;
        const [a, b, c, d] = ordered;
        const at = (x: number, depth: number) => interpolate(interpolate(a, b, x), interpolate(d, c, x), depth);
        const part = (left: number, right: number, near: number, far: number, low: number, high: number, partSide = side, partTop = top) =>
            box([at(left, near), at(right, near), at(right, far), at(left, far)], low * unit, high * unit, partSide, partTop);
        if (kind === "table" || kind === "chair") {
            for (const x of [0.04, 0.86]) {
                for (const depth of [0.05, 0.86]) part(x, x + 0.10, depth, depth + 0.09, 0, height - 0.06);
            }
            part(0, 1, 0, 1, height - 0.06, height);
        } else if (kind === "sofa") {
            part(0, 1, 0, 1, 0.10, 0.34);
            part(0.03, 0.97, 0.17, 0.97, 0.34, height, "#a39a8e", "#c6bbae");
        } else {
            part(0, 1, 0, 1, kind === "tv" ? 0.66 : 0, height);
        }
        if (hasBack) part(0.04, 0.96, 0, 0.16, height - 0.08, kind === "chair" ? 0.88 : 0.98);
    }
    drawFaces();
    return canvas.toDataURL("image/png");
}
