import { isHtmlId } from "./dot.js";
import { htmlLabel } from "./html-label.js";
import type { LayoutEdge, Point } from "./layout.js";
import { labelLines, numeric, textWidth } from "./metrics.js";
import { finite } from "./numbers.js";

/** A label underline and a connector ending on the rendered edge. */
export function decoration(edge: LayoutEdge): Point[] {
  const a = edge.attributes;
  if (!a.label || !edge.path || !["true", "1"].includes(a.decorate?.toLowerCase() ?? "")) return [];
  const size = numeric(a.fontsize, 14, 1);
  const lines = labelLines(a.label);
  const box = isHtmlId(a, "label", a.label) ? htmlLabel(a.label, a) : {
    width: Math.max(...lines.map(line => textWidth(line, size, a.fontname)), 0),
    height: finite(lines.length * size * 1.2)
  };
  const left = { x: finite(edge.label.x - box.width / 2), y: finite(edge.label.y + box.height / 2) };
  const right = { x: finite(edge.label.x + box.width / 2), y: left.y };
  let closest = edge.points[0]!;
  let distance = Infinity;
  let start = closest;
  const consider = (point: Point) => {
    const next = Math.hypot(point.x - left.x, point.y - left.y);
    if (next < distance) {
      distance = next;
      closest = point;
    }
  };
  // Layout emits only M/L/C. Sample the actual cubic, never its control polygon:
  // constant work per segment and just three emitted points per labeled edge.
  for (const match of edge.path.matchAll(/([MLC])([^MLC]+)/g)) {
    const values = match[2]!.trim().split(/[ ,]+/).map(Number);
    const end = { x: values.at(-2)!, y: values.at(-1)! };
    if (match[1] === "C") {
      for (let i = 1; i < 16; i++) {
        const t = i / 16, u = 1 - t;
        consider({
          x: u ** 3 * start.x + 3 * u * u * t * values[0]! + 3 * u * t * t * values[2]! + t ** 3 * end.x,
          y: u ** 3 * start.y + 3 * u * u * t * values[1]! + 3 * u * t * t * values[3]! + t ** 3 * end.y
        });
      }
    } else if (match[1] === "L") {
      const length = Math.hypot(end.x - start.x, end.y - start.y);
      if (length) {
        const dx = (end.x - start.x) / length, dy = (end.y - start.y) / length;
        const t = Math.max(0, Math.min(length, (left.x - start.x) * dx + (left.y - start.y) * dy));
        consider({ x: start.x + t * dx, y: start.y + t * dy });
      }
    }
    consider(end);
    start = end;
  }
  return [right, left, closest];
}
