import type {OdpCellBorders} from "./odp-cell-borders.js";

/** The inner stroke stops inside adjoining borders; side strokes join across lines. */
export function* paragraphDoubleBorderLines(borders: OdpCellBorders, edge: keyof OdpCellBorders,
  line: {x1: number; y1: number; x2: number; y2: number}, first: boolean, last: boolean, height: number) {
  const band = borders[edge]!.width / 3;
  const horizontal = edge === "top" || edge === "bottom";
  const join = (side: keyof OdpCellBorders) => {
    const adjacent = borders[side];
    return adjacent ? adjacent.width * (adjacent.style === "double" ? 2 / 3 : 1) : 0;
  };
  for (const inner of [false, true]) {
    const offset = (inner ? -band : band) * (edge === "top" || edge === "right" ? 1 : -1);
    let x1 = line.x1 + (horizontal ? inner ? join("left") : 0 : offset);
    let x2 = line.x2 + (horizontal ? inner ? -join("right") : 0 : offset);
    let y1 = line.y1 + (horizontal ? offset : inner && first ? -join("top") : 0);
    let y2 = line.y2 + (horizontal ? offset : inner && last ? join("bottom") : 0);
    if (edge === "bottom" || edge === "left") {
      [x1, x2] = [x2, x1]; [y1, y2] = [y2, y1];
    }
    // Writer exports positions on its top-down twip grid.
    yield {x1: Math.round(x1 * 20) / 20, x2: Math.round(x2 * 20) / 20,
      y1: height - Math.round((height - y1) * 20) / 20,
      y2: height - Math.round((height - y2) * 20) / 20, strokeWidth: band};
  }
}
