import { pathOperations } from "./structured-output.js";

type Point = [number, number];

/** Small, overlapping quads follow the rendered path without joining separate subpaths. */
export function* edgeMapPolygons(path: string): Generator<Point[]> {
  const quad = (start: Point, end: Point): Point[] => {
    const dx = end[0] - start[0],
      dy = end[1] - start[1];
    const length = Math.hypot(dx, dy);
    const x = length ? (3 * dx) / length : 3,
      y = length ? (3 * dy) / length : 0;
    return [
      [start[0] - x - y, start[1] - y + x],
      [end[0] + x - y, end[1] + y + x],
      [end[0] + x + y, end[1] + y - x],
      [start[0] - x + y, start[1] - y - x]
    ];
  };
  for (const operation of pathOperations(path, 0, false, true)) {
    const points = operation.points as Point[];
    if (operation.op === "L") {
      for (let i = 1; i < points.length; i++) yield quad(points[i - 1]!, points[i]!);
      continue;
    }
    for (let i = 1; i + 2 < points.length; i += 3) {
      const a = points[i - 1]!,
        b = points[i]!,
        c = points[i + 1]!,
        d = points[i + 2]!;
      // Linear interpolation error <= max|B''| / (8 * steps²).
      // Half a point is well inside the three-point hit tolerance.
      const curvature = Math.max(
        Math.hypot(a[0] - 2 * b[0] + c[0], a[1] - 2 * b[1] + c[1]),
        Math.hypot(b[0] - 2 * c[0] + d[0], b[1] - 2 * c[1] + d[1])
      );
      const steps = Math.max(1, Math.ceil(Math.sqrt(1.5 * curvature)));
      if (!Number.isFinite(steps) || steps > 256)
        throw new RangeError("edge map subdivision limit exceeded");
      let previous = a;
      for (let step = 1; step <= steps; step++) {
        const t = step / steps,
          u = 1 - t;
        const point: Point = [
          u ** 3 * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t ** 3 * d[0],
          u ** 3 * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t ** 3 * d[1]
        ];
        yield quad(previous, point);
        previous = point;
      }
    }
  }
}
