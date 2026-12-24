import type {Border, OdpCellBorders} from "./odp-cell-borders.js";

function widths(border: Border) {
  // Writer subtracts its fixed 15-twip line from each half of the authored
  // width. Only the outer line has a one-twip minimum; the inner may vanish.
  const variable = (Math.round(border.width * 10) - 15) / 20;
  return border.style === "outset"
    ? {outer: 0.75, gap: Math.max(0.1, variable), inner: Math.max(0, variable)}
    : {outer: Math.max(0.05, variable), gap: Math.max(0.1, variable), inner: 0.75};
}

/** Keep the authored ODF width in storage; only layout uses the resolved bands. */
export function paragraphBorderWidth(border: Border | null | undefined): number {
  if (border?.style !== "inset" && border?.style !== "outset") return border?.width ?? 0;
  const {outer, gap, inner} = widths(border);
  return outer + gap + inner;
}

export function* paragraphBeveledBorderLines(borders: OdpCellBorders, edge: keyof OdpCellBorders,
  line: {x1: number; y1: number; x2: number; y2: number}, first: boolean, last: boolean, height: number) {
  const border = borders[edge]!, bands = widths(border);
  const horizontal = edge === "top" || edge === "bottom";
  const channels = [0, 2, 4].map(offset => parseInt(border.color.slice(offset, offset + 2), 16) / 255);
  const light = (Math.min(...channels) + Math.max(...channels)) / 2;
  // Writer halves HSL lightness, preserving saturation for bright colors too.
  const shade = channels.map(channel => Math.round(255 * (light === 1 ? 0.5 : light <= 0.5 ? channel / 2
    : (channel - light) * light / (2 * (1 - light)) + light / 2)) / 255);
  const join = (side: keyof OdpCellBorders, outer: boolean) => {
    const adjacent = borders[side];
    if (adjacent?.style !== "inset" && adjacent?.style !== "outset") return paragraphBorderWidth(adjacent);
    const bands = widths(adjacent);
    return bands.gap + (outer ? Math.max(0.1, bands.outer) : bands.inner);
  };
  for (const inside of [false, true]) {
    const band = inside ? bands.inner : bands.outer;
    if (!band) continue;
    const center = (inside ? bands.outer + bands.gap : 0) + band / 2;
    const offset = (paragraphBorderWidth(border) / 2 - center) * (edge === "top" || edge === "right" ? 1 : -1);
    let x1 = line.x1 + (horizontal ? inside ? join("left", edge === "bottom") : 0 : offset);
    let x2 = line.x2 + (horizontal ? inside ? -join("right", edge === "top") : 0 : offset);
    let y1 = line.y1 + (horizontal ? offset : inside && first ? -join("top", edge === "left") : 0);
    let y2 = line.y2 + (horizontal ? offset : inside && last ? join("bottom", edge === "right") : 0);
    if (edge === "bottom" || edge === "left") {
      [x1, x2] = [x2, x1]; [y1, y2] = [y2, y1];
    }
    // Each side keeps the same band colors. The painted minimum is two twips
    // even when layout reserves only one; outset reverses inset's colors.
    yield {x1: Math.round(x1 * 20) / 20, x2: Math.round(x2 * 20) / 20,
      y1: height - Math.round((height - y1) * 20) / 20, y2: height - Math.round((height - y2) * 20) / 20,
      strokeWidth: Math.max(0.1, band), color: (inside !== (border.style === "outset") ? shade : channels).join(" ")};
  }
}
