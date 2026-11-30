import type { IdentifiedRoom } from '../../services/aiClient';
import { planRoutes, traceGridPath, validBounds, zoneColors, zoneKind } from './planAnalysis';

/** Tint the uploaded drawing itself; never replace it with a generated floor plan. */
export function annotatePlan(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, rooms: IdentifiedRoom[]) {
  let zoneCount = 0, routeCount = 0;
  const w = canvas.width, h = canvas.height;
  const original = context.getImageData(0, 0, w, h);
  const tint = document.createElement('canvas'); tint.width = w; tint.height = h;
  const layer = tint.getContext('2d')!;
  layer.fillStyle = '#FFFFFF'; layer.fillRect(0, 0, w, h);
  // More specific zones replace the public bounding area; never multiply overlapping tints.
  for (const kind of ['public', 'bedroom', 'service'] as const) for (const room of rooms) {
    const b = validBounds(room); if (!b || zoneKind(room) !== kind) continue;
    zoneCount++;
    layer.fillStyle = zoneColors[kind]; layer.fillRect(b.x * w, b.y * h, b.width * w, b.height * h);
  }
  context.save(); context.globalCompositeOperation = 'multiply'; context.drawImage(tint, 0, 0); context.restore();
  // Work on a compact obstacle grid; dark ink blocks routes, including walls and labels.
  const step = Math.max(3, Math.ceil(Math.max(w, h) / 260));
  const gw = Math.ceil(w / step), gh = Math.ceil(h / step);
  const ink = new Uint8Array(gw * gh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (Math.min(original.data[i], original.data[i + 1], original.data[i + 2]) < 100) ink[Math.floor(y / step) * gw + Math.floor(x / step)] = 1;
  }
  for (const route of planRoutes(rooms)) {
    if (route.rooms.length < 2 || route.rooms.some(r => !validBounds(r))) continue;
    const bounds = route.rooms.map(r => validBounds(r)!);
    const blocked = new Uint8Array(ink);
    for (let n = 0; n < blocked.length; n++) {
      const x = (n % gw + .5) * step / w, y = (Math.floor(n / gw) + .5) * step / h;
      if (!bounds.some(b => x >= b.x - .015 && x <= b.x + b.width + .015 && y >= b.y - .015 && y <= b.y + b.height + .015)) blocked[n] = 1;
    }
    const anchors = bounds.map(b => {
      let nearest = -1, best = Infinity;
      for (let n = 0; n < blocked.length; n++) {
        if (blocked[n]) continue;
        const x = (n % gw + .5) * step / w, y = (Math.floor(n / gw) + .5) * step / h;
        if (x < b.x || x > b.x + b.width || y < b.y || y > b.y + b.height) continue;
        const distance = (x - b.x - b.width * .5) ** 2 + (y - b.y - b.height * .5) ** 2;
        if (distance < best) { best = distance; nearest = n; }
      }
      return nearest;
    });
    const segments = anchors.slice(1).map((end, i) => traceGridPath(blocked, gw, gh, anchors[i], end));
    if (segments.some(s => s.length < 2)) continue;
    routeCount++;
    const points = segments.flat().map(n => [(n % gw + .5) * step, (Math.floor(n / gw) + .5) * step]);
    context.save(); context.strokeStyle = route.color; context.fillStyle = route.color;
    context.lineWidth = Math.max(2.5, Math.max(w, h) / 280); context.lineJoin = 'round'; context.lineCap = 'round';
    context.beginPath(); context.moveTo(points[0][0], points[0][1]);
    for (const [x, y] of points.slice(1)) context.lineTo(x, y);
    context.stroke();
    const end = points.at(-1)!, prev = points[Math.max(0, points.length - 4)];
    const angle = Math.atan2(end[1] - prev[1], end[0] - prev[0]), size = Math.max(12, context.lineWidth * 4.5);
    context.beginPath();context.moveTo(...end as [number, number]);
    context.lineTo(end[0] - size * Math.cos(angle - .5), end[1] - size * Math.sin(angle - .5));
    context.lineTo(end[0] - size * Math.cos(angle + .5), end[1] - size * Math.sin(angle + .5));context.closePath();context.strokeStyle = '#FFFFFF'; context.lineWidth = 1.5; context.stroke();context.fill();context.restore();
  }
  // Crop surrounding title/dimension margins only when every identified room is located.
  const known = rooms.filter(r => r.status !== 'unknown');
  if (known.length && known.every(validBounds)) {
    const boxes = known.map(r => validBounds(r)!);
    const x = Math.max(0, Math.min(...boxes.map(b => b.x)) - .03), y = Math.max(0, Math.min(...boxes.map(b => b.y)) - .03);
    const right = Math.min(1, Math.max(...boxes.map(b => b.x + b.width)) + .08), bottom = Math.min(1, Math.max(...boxes.map(b => b.y + b.height)) + .03);
    if (right - x > .3 && bottom - y > .3) {
      const crop = context.getImageData(Math.floor(x * w), Math.floor(y * h), Math.ceil((right - x) * w), Math.ceil((bottom - y) * h));
      canvas.width = crop.width; canvas.height = crop.height; context.putImageData(crop, 0, 0);
    }
  }
  return { zoneCount, routeCount };
}
