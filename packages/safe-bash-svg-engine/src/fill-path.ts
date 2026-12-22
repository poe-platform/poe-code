import type { PdfPathSegment } from "@poe-code/pdf-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

// PDF gives collapsed fills minimum coverage. SVG leaves collinear subpaths
// empty, including curves whose control points all lie on the same line.
export async function svgFillPath(segments: PdfPathSegment[], signal: AbortSignal): Promise<PdfPathSegment[]> {
  const filled: PdfPathSegment[] = [];
  let start = 0, x = 0, y = 0, startX = 0, startY = 0;
  let dx = 0, dy = 0, area = false, removed = false;
  const point = (px: number, py: number) => {
    if (dx === 0 && dy === 0) { dx = px - startX; dy = py - startY; }
    else if ((px - startX) * dy !== (py - startY) * dx) area = true;
  };
  const finish = (end: number) => {
    if (end > start) {
      if (area) {
        if (segments[start]!.kind !== "move" && segments[start]!.kind !== "rect") filled.push({ kind: "move", x: startX, y: startY });
        for (let i = start; i < end; i++) filled.push(segments[i]!);
      } else removed = true;
    }
    start = end; startX = x; startY = y; dx = dy = 0; area = false;
  };
  for (let i = 0; i < segments.length; i++) {
    if (i % 256 === 0) await yieldTurn(signal);
    const segment = segments[i]!;
    if (segment.kind === "move" || segment.kind === "rect") {
      finish(i);
      x = startX = segment.x; y = startY = segment.y;
      if (segment.kind === "rect") { area = segment.width !== 0 && segment.height !== 0; finish(i + 1); }
    } else if (segment.kind === "close") {
      x = startX; y = startY; finish(i + 1);
    } else {
      if (segment.kind === "cubic") { point(segment.x1, segment.y1); point(segment.x2, segment.y2); }
      point(segment.x, segment.y);
      x = segment.x; y = segment.y;
    }
  }
  finish(segments.length);
  return removed ? filled : segments;
}
