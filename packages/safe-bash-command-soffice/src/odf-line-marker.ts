import type { RetainedLineMarker } from "./retained-blocks.js";

/** ODF polygon markers use their own bounds, not the viewBox, for width and docking. */
export function odfLineMarker(path: string, width: number, centered: boolean, head: {x: number; y: number}, tail: {x: number; y: number}): RetainedLineMarker | undefined {
  if (path.length > 4096) throw new Error("ODF marker path limit exceeded");
  const points: {x: number; y: number; move: boolean}[] = [];
  let at = 0, command = "", x = 0, y = 0, startX = 0, startY = 0;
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
    if ("MmLlHhVvZz".includes(path[at]!)) command = path[at++]!;
    else if (!command || !"0123456789.+-".includes(path[at]!)) throw new Error("Unsupported ODF marker polygon path");
    const kind = command.toUpperCase(), relative = kind !== command;
    if (kind === "Z") { x = startX; y = startY; command = ""; continue; }
    if (!points.length && kind !== "M") throw new Error("Invalid ODF marker polygon start");
    if (kind !== "V") x = number() + (relative ? x : 0);
    if (kind !== "H") y = number() + (relative ? y : 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Invalid ODF marker coordinate");
    if (kind === "M") { startX = x; startY = y; command = relative ? "l" : "L"; }
    if (points.length === 512) throw new Error("ODF marker point limit exceeded");
    points.push({x, y, move: kind === "M"});
  }
  if (points.length < 3 || width <= 0 || head.x === tail.x && head.y === tail.y) return;
  const minX = Math.min(...points.map(point => point.x)), maxX = Math.max(...points.map(point => point.x));
  const minY = Math.min(...points.map(point => point.y)), maxY = Math.max(...points.map(point => point.y));
  if (maxX === minX || maxY === minY) return;
  const scale = width / (maxX - minX), length = (maxY - minY) * scale;
  const direction = Math.atan2(head.y - tail.y, head.x - tail.x) + Math.PI / 2;
  const cosine = Math.cos(direction), sine = Math.sin(direction);
  for (const point of points) {
    const x = (point.x - (minX + maxX) / 2) * scale, y = (point.y - minY) * scale - (centered ? length / 2 : 0);
    point.x = head.x + x * cosine - y * sine;
    point.y = head.y + x * sine + y * cosine;
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("Invalid ODF marker geometry");
  }
  // LibreOffice PolygonStrokeArrowPrimitive2D leaves width/15 overlap at each join.
  return {points, inset: Math.max(0, length * (centered ? 0.5 : 1) - width / 15)};
}
