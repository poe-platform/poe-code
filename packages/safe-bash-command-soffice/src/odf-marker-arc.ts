import type { RetainedLineMarker } from "./retained-blocks.js";

/** SVG endpoint arcs, split at LibreOffice's 30-degree ellipse boundaries. */
export function odfMarkerArc(x: number, y: number, rx: number, ry: number, rotation: number, large: boolean, sweep: boolean, endX: number, endY: number): RetainedLineMarker["points"] {
  if (x === endX && y === endY) return [];
  if (rx === 0 || ry === 0) return [{x: endX, y: endY, move: false}];
  rx = Math.abs(rx); ry = Math.abs(ry);
  const phi = rotation % 360 * Math.PI / 180, cosine = Math.cos(phi), sine = Math.sin(phi);
  const dx = x / 2 - endX / 2, dy = y / 2 - endY / 2;
  const px = cosine * dx + sine * dy, py = -sine * dx + cosine * dy;
  // Normalize before squaring: small authored radii are enlarged to reach both ends.
  const radiusScale = Math.hypot(px / rx, py / ry);
  if (!Number.isFinite(radiusScale) || radiusScale === 0) throw new Error("Invalid ODF marker arc geometry");
  if (radiusScale > 1) { rx *= radiusScale; ry *= radiusScale; }
  const ux = px / rx, uy = py / ry, distance = Math.hypot(ux, uy);
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 - distance * distance));
  const cx = factor * rx * (uy / distance), cy = -factor * ry * (ux / distance);
  const centerX = cosine * cx - sine * cy + x / 2 + endX / 2;
  const centerY = sine * cx + cosine * cy + y / 2 + endY / 2;
  const turn = 2 * Math.PI, sector = Math.PI / 6;
  const start = (Math.atan2((py - cy) / ry, (px - cx) / rx) + turn) % turn;
  const end = (Math.atan2((-py - cy) / ry, (-px - cx) / rx) + turn) % turn;
  // Generate positive sectors, then reverse their endpoints/controls for the other sweep.
  const from = sweep ? start : end, to = sweep ? end : start;
  const finish = to <= from ? to + turn : to;
  if (![rx, ry, centerX, centerY, from, finish].every(Number.isFinite)) throw new Error("Invalid ODF marker arc geometry");
  const transform = (a: number, b: number) => {
    // ODF's PolyPolygonBezierCoords stores generated controls in integer marker units.
    const x = centerX + cosine * rx * a - sine * ry * b, y = centerY + sine * rx * a + cosine * ry * b;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Invalid ODF marker arc geometry");
    return {x: Math.sign(x) * Math.round(Math.abs(x)), y: Math.sign(y) * Math.round(Math.abs(y))};
  };
  const points: RetainedLineMarker["points"] = [];
  let angle = from, phase = from;
  // One turn crosses at most twelve sector boundaries plus its final partial sector.
  for (let index = Math.floor(from / sector) + 1; angle < finish && points.length < 13; index++) {
    const next = Math.min(index * sector, finish), k = 4 / 3 * Math.tan((next - angle) / 4);
    const nextPhase = next === finish ? to : ((index - 1) % 12 + 1) * sector;
    if (next - angle > 1e-12) points.push({
      ...transform(Math.cos(nextPhase), Math.sin(nextPhase)), move: false,
      controls: [transform(Math.cos(phase) - k * Math.sin(phase), Math.sin(phase) + k * Math.cos(phase)),
        transform(Math.cos(nextPhase) + k * Math.sin(nextPhase), Math.sin(nextPhase) - k * Math.cos(nextPhase))]
    });
    angle = next; phase = nextPhase;
  }
  if (!sweep) {
    const endpoints = [transform(Math.cos(from), Math.sin(from)), ...points.map(point => ({x: point.x, y: point.y}))];
    points.reverse();
    for (const [index, point] of points.entries()) {
      const endpoint = endpoints[endpoints.length - index - 2]!;
      point.x = endpoint.x; point.y = endpoint.y;
      point.controls!.reverse();
    }
  }
  return points;
}
