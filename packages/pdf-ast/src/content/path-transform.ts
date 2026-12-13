import type { PdfPathSegment } from "../ast.js";

type Matrix6 = readonly [number, number, number, number, number, number];

export function transformPoint(m: Matrix6, x: number, y: number): [number, number] {
  return [x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];
}

/** Shared affine path transformation, including reflected rectangle winding. */
export function transformPathSegment(seg: PdfPathSegment, matrix: Matrix6): PdfPathSegment[] {
  const hasRotOrShear = Math.abs(matrix[1]) > 1e-6 || Math.abs(matrix[2]) > 1e-6;
  const transformedSegments: PdfPathSegment[] = [];

  if (seg.kind === "move") {
    const [x, y] = transformPoint(matrix, seg.x, seg.y);
    transformedSegments.push({ kind: "move", x, y });
  } else if (seg.kind === "line") {
    const [x, y] = transformPoint(matrix, seg.x, seg.y);
    transformedSegments.push({ kind: "line", x, y });
  } else if (seg.kind === "cubic") {
    const [x1, y1] = transformPoint(matrix, seg.x1, seg.y1);
    const [x2, y2] = transformPoint(matrix, seg.x2, seg.y2);
    const [x, y] = transformPoint(matrix, seg.x, seg.y);
    transformedSegments.push({ kind: "cubic", x1, y1, x2, y2, x, y });
  } else if (seg.kind === "rect") {
    if (hasRotOrShear || seg.width * matrix[0] < 0 || seg.height * matrix[3] < 0) {
      const [p0x, p0y] = transformPoint(matrix, seg.x, seg.y);
      const [p1x, p1y] = transformPoint(matrix, seg.x + seg.width, seg.y);
      const [p2x, p2y] = transformPoint(matrix, seg.x + seg.width, seg.y + seg.height);
      const [p3x, p3y] = transformPoint(matrix, seg.x, seg.y + seg.height);
      transformedSegments.push(
        { kind: "move", x: p0x, y: p0y },
        { kind: "line", x: p1x, y: p1y },
        { kind: "line", x: p2x, y: p2y },
        { kind: "line", x: p3x, y: p3y },
        { kind: "close" }
      );
    } else {
      const [x0, y0] = transformPoint(matrix, seg.x, seg.y);
      const [x1, y1] = transformPoint(matrix, seg.x + seg.width, seg.y + seg.height);
      transformedSegments.push({
        kind: "rect",
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        width: Math.abs(x1 - x0),
        height: Math.abs(y1 - y0),
      });
    }
  } else {
    transformedSegments.push(seg);
  }

  return transformedSegments;
}
