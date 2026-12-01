import { cadOutlineStructureLayer, type CadDivider, type CadRoomLabel } from "./cad-room-topology";
import type { DxfOutline, DxfPoint } from "./dxf-floor-plan";
import { planDistance, pointInPlanPolygon } from "./floor-plan-editor/layout";

const isWall = (outline: DxfOutline) => cadOutlineStructureLayer(outline) === "wall";
const isWallFill = (outline: DxfOutline) => outline.source?.type === "HATCH" && outline.closed && isWall(outline);
type Candidate = { name: string; points: DxfPoint[] };

function filterMask(source: Uint8Array, width: number, height: number, radius: number, dilate: boolean) {
    const rows = new Uint8Array(source.length);
    const result = new Uint8Array(source.length);
    for (const [input, output, outer, inner, stride, step] of [
        [source, rows, height, width, width, 1],
        [rows, result, width, height, 1, width],
    ] as const) {
        for (let line = 0; line < outer; line++) {
            const start = line * stride;
            let sum = 0;
            for (let j = 0; j < inner + radius; j++) {
                if (j < inner) sum += input[start + j * step];
                if (j > 2 * radius) sum -= input[start + (j - 2 * radius - 1) * step];
                if (j >= radius) output[start + (j - radius) * step] = Number(dilate ? sum > 0 : sum === 2 * radius + 1);
            }
        }
    }
    return result;
}

function traceCells(cells: Int32Array, length: number, visited: Uint8Array, id: number, width: number) {
    const pitch = width + 1;
    const next = new Map<number, number>();
    const edge = (from: number, to: number) => {
        if (next.has(from)) return false;
        next.set(from, to);
        return true;
    };
    for (let i = 0; i < length; i++) {
        const cell = cells[i], x = cell % width, y = Math.floor(cell / width);
        const corner = y * pitch + x;
        if (visited[cell - width] !== id && !edge(corner, corner + 1)) return;
        if (visited[cell + 1] !== id && !edge(corner + 1, corner + pitch + 1)) return;
        if (visited[cell + width] !== id && !edge(corner + pitch + 1, corner + pitch)) return;
        if (visited[cell - 1] !== id && !edge(corner + pitch, corner)) return;
    }
    let exterior: DxfPoint[] = [];
    let largest = 0;
    for (const first of next.keys()) {
        const points: DxfPoint[] = [];
        let edgeStart = first;
        let previousStep = 0;
        while (next.has(edgeStart)) {
            const end = next.get(edgeStart)!;
            const step = end - edgeStart;
            if (step !== previousStep) points.push({ x: edgeStart % pitch, y: Math.floor(edgeStart / pitch) });
            next.delete(edgeStart);
            edgeStart = end;
            previousStep = step;
        }
        if (edgeStart !== first || points.length < 3) continue;
        const area = points.reduce((sum, point, index) => {
            const end = points[(index + 1) % points.length];
            return sum + point.x * end.y - point.y * end.x;
        }, 0);
        if (area > largest) { exterior = points; largest = area; }
    }
    // Very jagged or self-touching contours are left for the designer to select.
    return exterior.length >= 4 && exterior.length <= 240 ? exterior : undefined;
}

export function traceCadRooms(outlines: DxfOutline[], labels: CadRoomLabel[], unit: number, dividers: CadDivider[],
    defaultLayerStrokes: ReadonlySet<string>): Candidate[] {
    const fills = outlines.filter(isWallFill);
    if (!labels.length || !fills.length) return [];
    const structure = outlines.filter((outline) => cadOutlineStructureLayer(outline)
        || (outline.source && !outline.blockId && defaultLayerStrokes.has(outline.source.handle)));
    const left = Math.min(...labels.map(({ point }) => point.x), ...fills.flatMap(({ points }) => points.map(({ x }) => x))) - 4000 / unit;
    const right = Math.max(...labels.map(({ point }) => point.x), ...fills.flatMap(({ points }) => points.map(({ x }) => x))) + 4000 / unit;
    const bottom = Math.min(...labels.map(({ point }) => point.y), ...fills.flatMap(({ points }) => points.map(({ y }) => y))) - 4000 / unit;
    const top = Math.max(...labels.map(({ point }) => point.y), ...fills.flatMap(({ points }) => points.map(({ y }) => y))) + 4000 / unit;
    const cell = Math.max(20 / unit, Math.max(right - left, top - bottom) / 1400);
    if (cell * unit > 60) return [];
    const width = Math.ceil((right - left) / cell), height = Math.ceil((top - bottom) / cell);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return [];
    const grid = ({ x, y }: DxfPoint) => ({ x: (x - left) / cell, y: (top - y) / cell });
    const draw = (points: DxfPoint[], closed: boolean, filled: boolean) => {
        ctx.beginPath();
        points.map(grid).forEach(({ x, y }, index) => index ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
        if (closed) ctx.closePath();
        if (filled) ctx.fill();
        ctx.stroke();
    };
    ctx.lineWidth = 1.4;
    for (const outline of structure) draw(outline.points, outline.closed, isWallFill(outline));
    for (const { start, end } of dividers) draw([start, end], false, false);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const source = Uint8Array.from({ length: width * height }, (_, index) => Number(pixels[index * 4 + 3] >= 85));
    const radius = Math.max(1, Math.round(120 / (unit * cell)));
    const mask = filterMask(filterMask(source, width, height, radius, true), width, height, radius, false);
    const visited = new Uint8Array(mask.length);
    const cells = new Int32Array(mask.length);
    const anchors = labels.map(({ point }) => {
        const { x, y } = grid(point);
        return Math.floor(y) * width + Math.floor(x);
    });
    return labels.slice(0, 254).flatMap(({ name }, index) => {
        const seed = anchors[index];
        if (mask[seed] || visited[seed]) return [];
        const mark = index + 1;
        let length = 1;
        cells[0] = seed;
        visited[seed] = mark;
        let exterior = false;
        for (let i = 0; i < length; i++) {
            const entry = cells[i], x = entry % width, y = Math.floor(entry / width);
            if (x === 0 || x === width - 1 || y === 0 || y === height - 1) { exterior = true; continue; }
            for (const neighbor of [entry - 1, entry + 1, entry - width, entry + width]) {
                if (!mask[neighbor] && !visited[neighbor]) {
                    visited[neighbor] = mark;
                    cells[length++] = neighbor;
                }
            }
        }
        if (exterior || length * (cell * unit) ** 2 < 700_000 || anchors.some((anchor, other) => other !== index && visited[anchor] === mark)) return [];
        const outline = traceCells(cells, length, visited, mark, width);
        if (!outline) return [];
        const points = outline.map(({ x, y }) => ({ x: left + x * cell, y: top - y * cell }));
        return labels.filter((label) => pointInPlanPolygon(label.point, points)).length === 1 ? [{ name, points }] : [];
    });
}

export function cadOpenRoomBays(outlines: DxfOutline[], labels: CadRoomLabel[], unit: number): Candidate[] {
    const verticalSides = outlines.filter(isWallFill).flatMap((outline) => outline.points.flatMap((point, index) => {
        const end = outline.points[(index + 1) % outline.points.length];
        return Math.abs(point.x - end.x) * unit < 10 && planDistance(point, end) * unit >= 2_500
            ? [{ x: (point.x + end.x) / 2, low: Math.min(point.y, end.y), high: Math.max(point.y, end.y) }] : [];
    }));
    return labels.flatMap(({ name, point }) => {
        if (!/^(会客厅|客厅|起居室)$/.test(name)) return [];
        const atLabel = verticalSides.filter(({ low, high }) => low < point.y && point.y < high);
        const left = atLabel.filter(({ x }) => x < point.x - 500 / unit).sort((a, b) => b.x - a.x)[0];
        const right = atLabel.filter(({ x }) => x > point.x + 500 / unit).sort((a, b) => a.x - b.x)[0];
        if (!left || !right) return [];
        const width = (right.x - left.x) * unit;
        if (width < 2800 || width > 7500) return [];
        const low = Math.max(left.low, right.low), high = Math.min(left.high, right.high);
        const depth = (high - low) * unit;
        if (depth < 2500 || depth > 7500 || Math.min(point.y - low, high - point.y) * unit < 450) return [];
        const near = (y: number) => labels.some(({ point: other }) => other.x > left.x && other.x < right.x
            && (y === low ? other.y < y : other.y > y) && Math.abs(other.y - y) * unit < 2300);
        if (!(Math.abs(left.low - right.low) * unit <= 150 || near(low))
            || !(Math.abs(left.high - right.high) * unit <= 150 || near(high))) return [];
        const points = [{ x: left.x, y: low }, { x: right.x, y: low }, { x: right.x, y: high }, { x: left.x, y: high }];
        return labels.filter((label) => pointInPlanPolygon(label.point, points)).length === 1 ? [{ name, points }] : [];
    });
}
