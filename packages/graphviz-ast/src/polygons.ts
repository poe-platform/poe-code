import type { Attributes } from "./dot.js";
import type { Point } from "./layout.js";
import { numeric } from "./metrics.js";

/** Polygon vertices relative to the node center, shared by drawing and edge clipping. */
export function polygonVertices(
  attributes: Attributes,
  width: number,
  height: number
): Point[] | undefined {
  const shape = attributes.shape ?? "ellipse";
  const sides: Record<string, number> = {
    triangle: 3,
    invtriangle: 3,
    pentagon: 5,
    hexagon: 6,
    septagon: 7,
    octagon: 8,
    doubleoctagon: 8,
    tripleoctagon: 8
  };
  let points: Point[];
  if (shape === "diamond")
    points = [
      { x: 0, y: -1 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: -1, y: 0 }
    ];
  else if (["trapezium", "invtrapezium", "parallelogram"].includes(shape)) {
    points =
      shape === "parallelogram"
        ? [
            { x: -0.6, y: -1 },
            { x: 1, y: -1 },
            { x: 0.6, y: 1 },
            { x: -1, y: 1 }
          ]
        : [
            { x: -0.6, y: -1 },
            { x: 0.6, y: -1 },
            { x: 1, y: 1 },
            { x: -1, y: 1 }
          ];
    if (shape === "invtrapezium") points = points.map((p) => ({ x: p.x, y: -p.y }));
  } else if (sides[shape] || shape === "polygon") {
    const count = sides[shape] ?? Math.floor(numeric(attributes.sides, 4, 3));
    if (count > 256) throw new RangeError("DOT polygon exceeds 256 sides");
    const angle =
      (numeric(attributes.orientation, 0) * Math.PI) / 180 +
      (shape === "invtriangle" ? Math.PI : 0);
    points = Array.from({ length: count }, (_, i) => {
      const theta =
        (2 * Math.PI * i) / count - Math.PI / 2 + (count % 2 === 0 ? Math.PI / count : 0) + angle;
      return { x: Math.cos(theta), y: Math.sin(theta) };
    });
    const minX = Math.min(...points.map((p) => p.x)),
      maxX = Math.max(...points.map((p) => p.x));
    const minY = Math.min(...points.map((p) => p.y)),
      maxY = Math.max(...points.map((p) => p.y));
    points = points.map((p) => ({
      x: ((p.x - minX) / (maxX - minX)) * 2 - 1,
      y: ((p.y - minY) / (maxY - minY)) * 2 - 1
    }));
  } else return undefined;
  return points.map((p) => ({ x: (p.x * width) / 2, y: (p.y * height) / 2 }));
}
