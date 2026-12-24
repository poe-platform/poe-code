import type {Border, OdpCellBorders} from "./odp-cell-borders.js";

function widths(border: Border) {
  if (border.style === "groove" || border.style === "ridge") {
    const twips = Math.round(border.width * 20);
    return {outer: Math.max(1, Math.round(twips / 4)) / 20, gap: Math.max(2, Math.round(twips / 2)) / 20, inner: Math.round(twips / 4) / 20};
  }
  // Writer subtracts its fixed 15-twip line from each half of the authored
  // width. Only the outer line has a one-twip minimum; the inner may vanish.
  const variable = (Math.round(border.width * 10) - 15) / 20;
  return border.style === "outset"
    ? {outer: 0.75, gap: Math.max(0.1, variable), inner: Math.max(0, variable)}
    : {outer: Math.max(0.05, variable), gap: Math.max(0.1, variable), inner: 0.75};
}

/** Keep the authored ODF width in storage; only layout uses the resolved bands. */
export function paragraphBorderWidth(border: Border | null | undefined): number {
  if (border?.style !== "inset" && border?.style !== "outset" && border?.style !== "groove" && border?.style !== "ridge") return border?.width ?? 0;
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
  // Groove and ridge keep hue and saturation while shifting HSL lightness.
  // Their middle band is painted, with the same color order on every side.
  const threeBands = border.style === "groove" || border.style === "ridge";
  const colors = threeBands ? (light >= 0.5 ? [-85, -42, 3] : light >= 0.25 ? [-43, 0, 40] : [-1, 42, 83]).map(shift => {
    const range = Math.max(...channels) - Math.min(...channels);
    const saturation = range === 0 ? 0 : range / (1 - Math.abs(2 * light - 1));
    const next = Math.max(0, Math.min(1, light + shift / 255));
    const chroma = (1 - Math.abs(2 * next - 1)) * saturation;
    return channels.map(channel => Math.round(255 * (range === 0 ? next : (channel - light) * chroma / range + next)) / 255);
  }) : border.style === "outset" ? [shade, channels] : [channels, shade];
  if (border.style === "ridge") colors.reverse();
  const join = (side: keyof OdpCellBorders, outer: boolean, index: number) => {
    if (!index) return 0;
    const adjacent = borders[side];
    if (adjacent?.style === "groove" || adjacent?.style === "ridge") {
      const bands = widths(adjacent);
      return bands.outer + (index === 2 || !threeBands ? bands.gap : 0);
    }
    if (adjacent?.style !== "inset" && adjacent?.style !== "outset") return paragraphBorderWidth(adjacent);
    const bands = widths(adjacent);
    return bands.gap + (outer ? Math.max(0.1, bands.outer) : bands.inner);
  };
  const strokes = threeBands ? [[bands.outer, 0], [bands.gap, bands.outer], [bands.inner, bands.outer + bands.gap]]
    : [[bands.outer, 0], [bands.inner, bands.outer + bands.gap]];
  for (const [index, [band, start]] of strokes.entries()) {
    if (!band) continue;
    const center = start! + band / 2;
    const offset = (paragraphBorderWidth(border) / 2 - center) * (edge === "top" || edge === "right" ? 1 : -1);
    let x1 = line.x1 + (horizontal ? join("left", edge === "bottom", index) : offset);
    let x2 = line.x2 + (horizontal ? -join("right", edge === "top", index) : offset);
    let y1 = line.y1 + (horizontal ? offset : first ? -join("top", edge === "left", index) : 0);
    let y2 = line.y2 + (horizontal ? offset : last ? join("bottom", edge === "right", index) : 0);
    if (edge === "bottom" || edge === "left") {
      [x1, x2] = [x2, x1]; [y1, y2] = [y2, y1];
    }
    // Each side keeps the same band colors. The painted minimum is two twips
    // even when layout reserves only one; outset reverses inset's colors.
    yield {x1: Math.round(x1 * 20) / 20, x2: Math.round(x2 * 20) / 20,
      y1: height - Math.round((height - y1) * 20) / 20, y2: height - Math.round((height - y2) * 20) / 20,
      strokeWidth: Math.max(0.1, band), color: colors[index]!.join(" ")};
  }
}
