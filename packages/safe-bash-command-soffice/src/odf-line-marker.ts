import { odfMarkerArc } from "./odf-marker-arc.js";
import type { RetainedLineMarker } from "./retained-blocks.js";

/** ODF markers use their own bounds, not the viewBox, for width and docking. */
export function odfLineMarker(path: string, width: number, centered: boolean, head: {x: number; y: number}, tail: {x: number; y: number}): RetainedLineMarker | undefined {
  if (path.length > 4096) throw new Error("ODF marker path limit exceeded");
  const points: RetainedLineMarker["points"] = [];
  let coordinates = 0, closed = false;
  let at = 0, command = "", x = 0, y = 0, startX = 0, startY = 0;
  let previousControl: {x: number; y: number} | undefined;
  let previousQuadratic: {x: number; y: number} | undefined;
  const skip = () => { while (at < path.length && (path[at] === "," || !path[at]!.trim())) at++; };
  const number = () => {
    skip();
    const start = at;
    if (path[at] === "+" || path[at] === "-") at++;
    let digits = 0;
    while (at < path.length && "0123456789".includes(path[at]!)) { at++; digits++; }
    if (path[at] === ".") {
      at++;
      while (at < path.length && "0123456789".includes(path[at]!)) { at++; digits++; }
    }
    if (!digits) throw new Error("Invalid ODF marker coordinate");
    if (path[at] === "e" || path[at] === "E") {
      at++;
      if (path[at] === "+" || path[at] === "-") at++;
      const exponent = at;
      while (at < path.length && "0123456789".includes(path[at]!)) at++;
      if (at === exponent) throw new Error("Invalid ODF marker coordinate");
    }
    const value = Number(path.slice(start, at));
    if (!Number.isFinite(value)) throw new Error("Invalid ODF marker coordinate");
    return value;
  };
  while (at < path.length) {
    skip();
    if (at === path.length) break;
    if ("MmLlHhVvCcSsQqTtAaZz".includes(path[at]!)) command = path[at++]!;
    else if (!command || !"0123456789.+-".includes(path[at]!)) throw new Error("Unsupported ODF marker path");
    const kind = command.toUpperCase(), relative = kind !== command;
    if (kind === "Z") { x = startX; y = startY; command = ""; closed = true; previousControl = previousQuadratic = undefined; continue; }
    if (!points.length && kind !== "M") throw new Error("Invalid ODF marker polygon start");
    if (closed && kind !== "M" && (points.at(-1)!.x !== x || points.at(-1)!.y !== y)) {
      points.push({x, y, move: false}); coordinates++;
    }
    closed = false;
    if (kind === "A") {
      const rx = number(), ry = number(), rotation = number();
      skip();
      if (path[at] !== "0" && path[at] !== "1") throw new Error("Invalid ODF marker arc flag");
      const large = path[at++] === "1";
      skip();
      if (path[at] !== "0" && path[at] !== "1") throw new Error("Invalid ODF marker arc flag");
      const sweep = path[at++] === "1";
      const endX = number() + (relative ? x : 0), endY = number() + (relative ? y : 0);
      if (!Number.isFinite(endX) || !Number.isFinite(endY)) throw new Error("Invalid ODF marker coordinate");
      const arc = odfMarkerArc(x, y, rx, ry, rotation, large, sweep, endX, endY);
      coordinates += arc.reduce((count, point) => count + (point.controls ? 3 : 1), 0);
      if (coordinates > 512) throw new Error("ODF marker point limit exceeded");
      points.push(...arc);
      x = endX; y = endY; previousControl = previousQuadratic = undefined;
      continue;
    }
    const previousX = x, previousY = y;
    const quadratic = kind === "Q" ? {x: number() + (relative ? x : 0), y: number() + (relative ? y : 0)}
      : kind === "T" && previousQuadratic ? {x: x + (x - previousQuadratic.x), y: y + (y - previousQuadratic.y)} : undefined;
    // Without a preceding Q/T, T is a straight edge with its implicit control at
    // the current point. Keep that control for a subsequent T, independently of S.
    previousQuadratic = quadratic ?? (kind === "T" ? {x, y} : undefined);
    let controls: RetainedLineMarker["points"][number]["controls"] = kind === "C" || kind === "S" ? [
      kind === "S" ? {x: x + (x - (previousControl?.x ?? x)), y: y + (y - (previousControl?.y ?? y))}
        : {x: number() + (relative ? x : 0), y: number() + (relative ? y : 0)},
      {x: number() + (relative ? x : 0), y: number() + (relative ? y : 0)}
    ] : undefined;
    previousControl = controls?.[1];
    if (kind !== "V") x = number() + (relative ? x : 0);
    if (kind !== "H") y = number() + (relative ? y : 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Invalid ODF marker coordinate");
    // Degree elevation preserves the quadratic exactly. Divide before adding to
    // avoid overflowing finite coordinates while forming the weighted controls.
    if (quadratic) controls = [
      {x: previousX / 3 + quadratic.x / 3 * 2, y: previousY / 3 + quadratic.y / 3 * 2},
      {x: x / 3 + quadratic.x / 3 * 2, y: y / 3 + quadratic.y / 3 * 2}
    ];
    if (controls?.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) throw new Error("Invalid ODF marker coordinate");
    if (kind === "M") { startX = x; startY = y; command = relative ? "l" : "L"; }
    coordinates += controls ? 3 : 1;
    if (coordinates > 512) throw new Error("ODF marker point limit exceeded");
    points.push({x, y, move: kind === "M", ...(controls ? {controls} : {})});
  }
  if (coordinates < 3 || width <= 0 || head.x === tail.x && head.y === tail.y) return;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [index, point] of points.entries()) {
    minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y); maxY = Math.max(maxY, point.y);
    if (!point.controls) continue;
    const previous = points[index - 1]!;
    for (const axis of ["x", "y"] as const) {
      const p0 = previous[axis], p1 = point.controls[0][axis], p2 = point.controls[1][axis], p3 = point[axis];
      // Solve the cubic derivative, not the control polygon's bounds. Normalize
      // coefficients to keep the quadratic discriminant finite for large paths.
      const magnitude = Math.max(Math.abs(p0), Math.abs(p1), Math.abs(p2), Math.abs(p3)) || 1;
      const d0 = p1 / magnitude - p0 / magnitude, d1 = p2 / magnitude - p1 / magnitude, d2 = p3 / magnitude - p2 / magnitude;
      const a = d0 - 2 * d1 + d2, b = 2 * (d1 - d0), c = d0;
      const discriminant = b * b - 4 * a * c;
      const roots = a === 0 ? (b === 0 ? [] : [-c / b]) : discriminant < 0 ? []
        : [(-b + Math.sqrt(discriminant)) / (2 * a), (-b - Math.sqrt(discriminant)) / (2 * a)];
      for (const t of roots) if (t > 0 && t < 1) {
        const u = 1 - t, value = u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
        if (axis === "x") { minX = Math.min(minX, value); maxX = Math.max(maxX, value); }
        else { minY = Math.min(minY, value); maxY = Math.max(maxY, value); }
      }
    }
  }
  if (maxX === minX || maxY === minY) return;
  const scale = width / (maxX - minX), length = (maxY - minY) * scale;
  const direction = Math.atan2(head.y - tail.y, head.x - tail.x) + Math.PI / 2;
  const cosine = Math.cos(direction), sine = Math.sin(direction);
  for (const endpoint of points) for (const point of [endpoint, ...endpoint.controls ?? []]) {
    const x = (point.x - (minX + maxX) / 2) * scale, y = (point.y - minY) * scale - (centered ? length / 2 : 0);
    point.x = head.x + x * cosine - y * sine;
    point.y = head.y + x * sine + y * cosine;
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("Invalid ODF marker geometry");
  }
  // LibreOffice PolygonStrokeArrowPrimitive2D leaves width/15 overlap at each join.
  return {points, inset: Math.max(0, length * (centered ? 0.5 : 1) - width / 15)};
}
