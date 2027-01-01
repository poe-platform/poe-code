import { htmlIds, isHtmlId, type Attributes } from "./dot.js";
import { htmlLabel } from "./html-label.js";
import type { LayoutEdge, Point } from "./layout.js";
import { labelLines, labelSize, numeric, textWidth } from "./metrics.js";
import { finite } from "./numbers.js";

export interface EndpointLabel extends Point {
  width: number;
  height: number;
  attributes: Attributes;
}

/** Place at the final clipped endpoint, in the tangent's polar coordinates. */
export function endpointLabels(
  edge: LayoutEdge,
  horizontal: boolean,
  splines: string
): EndpointLabel[] {
  if (edge.attributes.style?.includes("invis")) return [];
  const labels: EndpointLabel[] = [];
  const a = edge.attributes;
  for (const name of ["taillabel", "headlabel"] as const) {
    const label = a[name];
    if (!label) continue;
    const attributes: Attributes = {
      label,
      fontname: a.labelfontname ?? a.fontname ?? "Times,serif",
      fontcolor: a.labelfontcolor ?? a.fontcolor ?? "black",
      fontsize: a.labelfontsize ?? a.fontsize ?? "14"
    };
    const html = isHtmlId(a, name, label);
    if (html) attributes[htmlIds] = { label };
    const size = numeric(attributes.fontsize, 14, 1);
    const lines = html ? [] : labelLines(label);
    const box = html
      ? htmlLabel(label, attributes)
      : {
          width: Math.max(...lines.map((line) => textWidth(line, size, attributes.fontname)), 0),
          height: finite(lines.length * size * 1.2)
        };
    const head = name === "headlabel";
    const origin = head ? edge.points.at(-1)! : edge.points[0]!;
    let toward = origin;
    for (
      let i = head ? edge.points.length - 2 : 1;
      i >= 0 && i < edge.points.length;
      i += head ? -1 : 1
    ) {
      toward = edge.points[i]!;
      if (toward.x !== origin.x || toward.y !== origin.y) break;
    }
    let dx = toward.x - origin.x;
    let dy = toward.y - origin.y;
    // The two-point spline uses axis-aligned control points.
    if (edge.points.length === 2 && ["true", "spline", "curved"].includes(splines)) {
      if (horizontal && dx) dy = 0;
      else if (!horizontal && dy) dx = 0;
    }
    const angle = Math.atan2(dy, dx) - ((numeric(a.labelangle, -25, -180) % 360) * Math.PI) / 180;
    const distance = finite(numeric(a.labeldistance, 1) * 10);
    const loop = edge.tail.id === edge.head.id && a.labeldistance === undefined && a.labelangle === undefined;
    labels.push({
      x: finite(loop && horizontal ? origin.x + (head ? 1 : -1) * (box.width / 2 + 6) : origin.x + Math.cos(angle) * distance),
      y: finite(loop && !horizontal ? origin.y + (head ? 1 : -1) * (box.height / 2 + 6) : origin.y + Math.sin(angle) * distance),
      width: box.width,
      height: box.height,
      attributes
    });
  }
  if (edge.tail.id === edge.head.id && a.labeldistance === undefined && a.labelangle === undefined) {
    const occupied = a.label ? [{ ...edge.label, ...labelSize(a) }] : [];
    const axis = horizontal ? "y" : "x";
    const dimension = horizontal ? "height" : "width";
    const direction = horizontal ? -1 : 1;
    for (const label of labels) {
      // Move outward only when a default label overlaps another loop label.
      for (let pass = 0; pass <= occupied.length; pass++) {
        const other = occupied.find(box =>
          Math.abs(box.x - label.x) < (box.width + label.width) / 2 + 6 &&
          Math.abs(box.y - label.y) < (box.height + label.height) / 2 + 6
        );
        if (!other) break;
        label[axis] = finite(other[axis] + direction * ((other[dimension] + label[dimension]) / 2 + 6));
      }
      occupied.push(label);
    }
  }
  return labels;
}
