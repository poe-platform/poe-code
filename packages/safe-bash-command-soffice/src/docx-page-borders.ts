import { docxTableBorder } from "./docx-table-borders.js";

export const docxPageEdges = ["top", "left", "bottom", "right"] as const;
export type DocxPageBorders = Partial<Record<typeof docxPageEdges[number], {width: number; color: string; space: number; shadow?: boolean; style?: NonNullable<ReturnType<typeof docxTableBorder>>["style"] | "thinThickSmallGap" | "thickThinSmallGap" | "thinThickMediumGap" | "thickThinMediumGap" | "thinThickLargeGap" | "thickThinLargeGap" | "threeDEmboss" | "threeDEngrave" | "outset" | "inset"}>> & {offsetFrom?: "page" | "text"; bounds?: Record<typeof docxPageEdges[number], number>};

export function validateDocxPageBorders(offset: string | undefined, display: string | undefined): "page" | "text" {
  if ((offset !== undefined && offset !== "page" && offset !== "text") || (display !== undefined && display !== "allPages"))
    throw new Error("Unsupported DOCX page border positioning or display");
  return offset ?? "text";
}

export function docxPageBorder(style: string | undefined, size: string | undefined, color: string | undefined, space: string | undefined, shadow?: string): DocxPageBorders["top"] {
  const border = docxTableBorder(style === "thinThickSmallGap" || style === "thickThinSmallGap" || style === "thinThickMediumGap" || style === "thickThinMediumGap" || style === "thinThickLargeGap" || style === "thickThinLargeGap" || style === "threeDEmboss" || style === "threeDEngrave" || style === "outset" || style === "inset" ? "single" : style, size, color);
  if (!border) return undefined;
  if (space !== undefined && (!space || space.length > 2 || [...space].some(char => char < "0" || char > "9") || Number(space) > 31))
    throw new Error("Invalid DOCX page border space");
  if (style === "outset" || style === "inset") return {...border, style, width: border.width * 2 + 0.75, space: Number(space ?? 0), shadow: shadow === "1" || shadow === "true" || shadow === "on"};
  if (style === "threeDEmboss" || style === "threeDEngrave") return {...border, style, width: border.width * 2, space: Number(space ?? 0), shadow: shadow === "1" || shadow === "true" || shadow === "on"};
  // Word's sz measures the thick component for small/medium gaps, but the
  // gap for large gaps, whose strokes are fixed at 30 and 15 twips.
  if (style === "thinThickSmallGap" || style === "thickThinSmallGap" || style === "thinThickMediumGap" || style === "thickThinMediumGap" || style === "thinThickLargeGap" || style === "thickThinLargeGap") return {...border, style, width: style === "thinThickLargeGap" || style === "thickThinLargeGap" ? border.width + 2.25 : style === "thinThickMediumGap" || style === "thickThinMediumGap" ? border.width * 2 : border.width + 1.5, space: Number(space ?? 0), shadow: shadow === "1" || shadow === "true" || shadow === "on"};
  return {...border, space: Number(space ?? 0), shadow: shadow === "1" || shadow === "true" || shadow === "on"};
}

// Writer rounds the variable component and gap to twips after subtracting
// the fixed 15-twip line from each half of the imported total width.
function insetOutsetWidths(border: NonNullable<DocxPageBorders["top"]>) {
  const variable = Math.max(0, Math.round(border.width * 10) - 15) / 20;
  return {outer: border.style === "inset" ? variable : 0.75, inner: border.style === "inset" ? 0.75 : variable, gap: Math.max(0.1, variable)};
}

export function docxPageBorderMargins(margins: Record<typeof docxPageEdges[number], number> | undefined, borders: DocxPageBorders | undefined) {
  if (!margins || borders?.offsetFrom !== "page") return;
  for (const edge of docxPageEdges) {
    const border = borders[edge];
    if (border?.style !== "outset" && border?.style !== "inset") continue;
    const {outer, inner, gap} = insetOutsetWidths(border);
    // Page-relative distance reserves the imported width, while the body frame
    // uses the resolved components. Keep that difference in the body margins.
    margins[edge] += outer + inner + gap - border.width;
  }
}

export function* docxPageBorderPaint(borders: DocxPageBorders | undefined, width: number, height: number, margins?: Record<typeof docxPageEdges[number], number>) {
  if (!borders) return;
  // An unbordered edge keeps its body margin; present edges retain their page inset.
  let left = borders.bounds?.left ?? borders.left?.space ?? margins?.left ?? 54, right = width - (borders.bounds?.right ?? borders.right?.space ?? margins?.right ?? 54);
  let bottom = borders.bounds?.bottom ?? borders.bottom?.space ?? margins?.bottom ?? 54, top = height - (borders.bounds?.top ?? borders.top?.space ?? margins?.top ?? 72);
  if (borders.offsetFrom === "text") {
    // Text-relative borders extend outward from the body by spacing plus their
    // full thickness; the existing line placement then uses the stroke center.
    left = (margins?.left ?? 54) - (borders.left ? borders.left.space + borders.left.width : 0);
    right = width - (margins?.right ?? 54) + (borders.right ? borders.right.space + borders.right.width : 0);
    bottom = (margins?.bottom ?? 54) - (borders.bottom ? borders.bottom.space + borders.bottom.width : 0);
    top = height - (margins?.top ?? 72) + (borders.top ? borders.top.space + borders.top.width : 0);
  }
  if (borders.right?.shadow) {
    // Writer derives the bottom-right shadow from the right edge and reserves
    // its width inside the page frame, with inclusive twip bounds.
    const shadow = borders.right.width;
    yield {x: left + shadow - 0.1, y: bottom + 0.05, width: right - left - shadow + 0.05, height: shadow - 0.05, fill: {r: 0, g: 0, b: 0}};
    yield {x: right - shadow, y: bottom + shadow - 0.05, width: shadow - 0.05, height: top - bottom - 2 * shadow + 0.15, fill: {r: 0, g: 0, b: 0}};
    right -= shadow - 0.05;
    bottom += shadow - 0.05;
  }
  // Relief colors overlap at corners; retain Writer's clockwise paint order.
  const edges = docxPageEdges.some(edge => borders[edge]?.style === "threeDEmboss" || borders[edge]?.style === "threeDEngrave" || borders[edge]?.style === "outset" || borders[edge]?.style === "inset") ? ["top", "right", "bottom", "left"] as const : docxPageEdges;
  for (const edge of edges) {
    const border = borders[edge];
    if (!border) continue;
    const horizontal = edge === "top" || edge === "bottom";
    const stroke = {r: parseInt(border.color.slice(0, 2), 16) / 255, g: parseInt(border.color.slice(2, 4), 16) / 255, b: parseInt(border.color.slice(4, 6), 16) / 255};
    if (border.style === "threeDEmboss" || border.style === "threeDEngrave") {
      // Writer adjusts HSL lightness according to the original color's range.
      // Scale chroma around lightness to preserve hue and saturation.
      const channels = [stroke.r, stroke.g, stroke.b];
      const low = Math.min(...channels), high = Math.max(...channels), light = (low + high) / 2;
      const saturation = high === low ? 0 : (high - low) / (1 - Math.abs(2 * light - 1));
      const colors = (light >= 0.5 ? [3, -42, -85] : light >= 0.25 ? [40, 0, -43] : [83, 42, -1]).map(shift => {
        const next = Math.max(0, Math.min(1, light + shift / 255));
        const chroma = (1 - Math.abs(2 * next - 1)) * saturation;
        const [r, g, b] = channels.map(channel => Math.round(255 * (high === low ? next : (channel - light) * chroma / (high - low) + next)) / 255);
        return {r: r!, g: g!, b: b!};
      });
      // Engraving reverses the highlight and shade of the embossed frame.
      if ((edge === "bottom" || edge === "right") !== (border.style === "threeDEngrave")) colors.reverse();
      // Three touching bands occupy 1/4, 1/2, 1/4 of the allocated frame.
      for (const [index, offset] of [0, 0.25, 0.75].entries()) {
        const strokeWidth = border.width * (index === 1 ? 0.5 : 0.25);
        const inset = border.width * offset + strokeWidth / 2;
        const start = borders[horizontal ? "left" : "bottom"], end = borders[horizontal ? "right" : "top"];
        const startInset = index === 0 || !start ? 0 : start.width * ((start.style === "threeDEmboss" || start.style === "threeDEngrave") ? offset : 1);
        const endInset = index === 0 || !end ? 0 : end.width * ((end.style === "threeDEmboss" || end.style === "threeDEngrave") ? offset : 1);
        const x = edge === "left" ? left + inset : right - 0.05 - inset;
        const y = edge === "top" ? top - inset : bottom + 0.05 + inset;
        yield {
          x1: horizontal ? left + startInset : x, x2: horizontal ? right - 0.05 - endInset : x,
          y1: horizontal ? y : bottom + 0.05 + startInset, y2: horizontal ? y : top - endInset,
          strokeWidth, dashArray: [], stroke: colors[index]!
        };
      }
      continue;
    }
    if (border.style === "outset" || border.style === "inset") {
      const leading = edge === "top" || edge === "left";
      const components = insetOutsetWidths(border);
      const outer = leading ? components.outer : components.inner;
      const inner = leading ? components.inner : components.outer;
      const channels = [stroke.r, stroke.g, stroke.b];
      const low = Math.min(...channels), high = Math.max(...channels), light = (low + high) / 2;
      // Inset/outset halve HSL lightness; bright colors retain their saturation.
      const [r, g, b] = channels.map(channel => Math.round(255 * (light === 1 ? 0.5 : light <= 0.5 ? channel / 2 : (channel - light) * light / (2 * (1 - light)) + light / 2)) / 255);
      const shade = {r: r!, g: g!, b: b!};
      for (const inside of [false, true]) {
        const strokeWidth = inside ? inner : outer;
        if (!strokeWidth) continue;
        const center = (inside ? outer + components.gap : 0) + strokeWidth / 2;
        const inset = (leading ? Math.round(center * 20) : Math.floor(center * 20) + 1) / 20;
        const trim = (adjacent: DocxPageBorders["top"]) => {
          if (!inside || !adjacent) return 0;
          if (adjacent.style !== "outset" && adjacent.style !== "inset") return adjacent.width;
          const widths = insetOutsetWidths(adjacent);
          return widths.gap + (edge === "top" || edge === "right" ? widths.inner : widths.outer);
        };
        const start = trim(borders[horizontal ? "left" : "bottom"]), end = trim(borders[horizontal ? "right" : "top"]);
        const x = edge === "left" ? left + inset : right - inset;
        const y = edge === "top" ? top - inset : bottom + inset;
        yield {
          x1: horizontal ? left + start : x, x2: horizontal ? right - 0.05 - end : x,
          y1: horizontal ? y : bottom + 0.05 + start, y2: horizontal ? y : top - end,
          strokeWidth, dashArray: [], stroke: (inside === leading) !== (border.style === "inset") ? stroke : shade
        };
      }
      continue;
    }
    if (border.style === "thinThickSmallGap" || border.style === "thickThinSmallGap" || border.style === "thinThickMediumGap" || border.style === "thickThinMediumGap" || border.style === "thinThickLargeGap" || border.style === "thickThinLargeGap") {
      // Writer reverses the two components on the bottom/right edges. Centers
      // round to twips, with inclusive bounds on those two edges.
      const leading = edge === "top" || edge === "left";
      const thickOutside = (border.style === "thinThickSmallGap" || border.style === "thinThickMediumGap" || border.style === "thinThickLargeGap") === leading;
      const gap = border.style === "thinThickLargeGap" || border.style === "thickThinLargeGap" ? border.width - 2.25 : border.style === "thinThickMediumGap" || border.style === "thickThinMediumGap" ? border.width / 4 : 0.75;
      const thin = border.style === "thinThickLargeGap" || border.style === "thickThinLargeGap" ? 0.75 : gap;
      const thick = border.width - gap - thin;
      const outer = thickOutside ? thick : thin;
      const inner = thickOutside ? thin : thick;
      for (const inside of [false, true]) {
        const strokeWidth = inside ? inner : outer;
        const center = (inside ? outer + gap : 0) + strokeWidth / 2;
        const inset = (leading ? Math.round(center * 20) : Math.floor(center * 20) + 1) / 20;
        // Inner joins extend into the adjoining component, retaining Writer's
        // asymmetric corner coverage instead of cutting a uniform inner frame.
        const trim = (adjacent: DocxPageBorders["top"]) => !inside || !adjacent ? 0
          : adjacent.style === "thinThickLargeGap" || adjacent.style === "thickThinLargeGap" ? adjacent.width - ((adjacent.style === "thinThickLargeGap") === (edge === "top" || edge === "right") ? 1.5 : 0.75)
          : adjacent.style === "thinThickMediumGap" || adjacent.style === "thickThinMediumGap" ? adjacent.width * ((adjacent.style === "thinThickMediumGap") === (edge === "top" || edge === "right") ? 0.5 : 0.75)
          : adjacent.style === "thinThickSmallGap" || adjacent.style === "thickThinSmallGap"
            ? (adjacent.style === "thinThickSmallGap") === (edge === "top" || edge === "right") ? 1.5 : adjacent.width - 0.75
          : adjacent.style === "double" ? adjacent.width * 2 / 3 : adjacent.width;
        const start = trim(borders[horizontal ? "left" : "bottom"]);
        const end = trim(borders[horizontal ? "right" : "top"]);
        const x = edge === "left" ? left + inset : right - inset;
        const y = edge === "top" ? top - inset : bottom + inset;
        yield {
          x1: horizontal ? left + start : x, x2: horizontal ? right - 0.05 - end : x,
          y1: horizontal ? y : bottom + 0.05 + start, y2: horizontal ? y : top - end,
          strokeWidth, dashArray: [], stroke
        };
      }
      continue;
    }
    if (border.style === "double") {
      const strokeWidth = border.width / 3;
      // Each component and the blank gap occupy one third of the allocated band.
      // Inner components meet the adjacent inner frame, leaving its corner gap clear.
      for (const inner of [false, true]) {
        const inset = inner ? 2 * strokeWidth : 0;
        const start = borders[horizontal ? "left" : "bottom"], end = borders[horizontal ? "right" : "top"];
        const startInset = inner && start ? start.width * (start.style === "double" ? 2 / 3 : 1) : 0;
        const endInset = inner && end ? end.width * (end.style === "double" ? 2 / 3 : 1) : 0;
        const x = edge === "left" ? left + inset + strokeWidth / 2 : right - 0.05 - inset - strokeWidth / 2;
        const y = edge === "top" ? top - inset - strokeWidth / 2 : bottom + 0.05 + inset + strokeWidth / 2;
        yield {
          x1: horizontal ? left + startInset : x, x2: horizontal ? right - 0.05 - endInset : x,
          y1: horizontal ? y : bottom + 0.05 + startInset, y2: horizontal ? y : top - endInset,
          strokeWidth, dashArray: [], stroke
        };
      }
      continue;
    }
    const x = edge === "left" ? left + border.width / 2 : right - border.width / 2;
    const y = edge === "top" ? top - border.width / 2 : bottom + border.width / 2;
    let x1 = horizontal ? left : x, x2 = horizontal ? right : x;
    // Solid vertical edges must span patterned and compound-border gaps at each corner.
    let y1 = horizontal ? y : bottom + (borders.bounds || borders.bottom?.style === "dotted" || borders.bottom?.style === "dashed" || borders.bottom?.style === "dotDash" || borders.bottom?.style === "dotDotDash" || borders.bottom?.style === "dashSmallGap" || borders.bottom?.style === "double" || borders.bottom?.style === "thinThickSmallGap" || borders.bottom?.style === "thickThinSmallGap" || borders.bottom?.style === "thinThickMediumGap" || borders.bottom?.style === "thickThinMediumGap" || borders.bottom?.style === "thinThickLargeGap" || borders.bottom?.style === "thickThinLargeGap" ? 0 : borders.bottom?.width ?? 0);
    let y2 = horizontal ? y : top - (borders.bounds || borders.top?.style === "dotted" || borders.top?.style === "dashed" || borders.top?.style === "dotDash" || borders.top?.style === "dotDotDash" || borders.top?.style === "dashSmallGap" || borders.top?.style === "double" || borders.top?.style === "thinThickSmallGap" || borders.top?.style === "thickThinSmallGap" || borders.top?.style === "thinThickMediumGap" || borders.top?.style === "thickThinMediumGap" || borders.top?.style === "thinThickLargeGap" || borders.top?.style === "thickThinLargeGap" ? 0 : borders.top?.width ?? 0);
    const dashArray = border.style === "dotted" ? [0.5, 1] : border.style === "dashed" ? [8, 2.5] : border.style === "dotDash" ? [8, 2.5, 2.5, 2.5] : border.style === "dotDotDash" ? [8, 2.5, 2.5, 2.5, 2.5, 2.5] : border.style === "dashSmallGap" ? [3, 1] : [];
    // Writer starts each patterned edge at phase zero, clockwise, with inclusive
    // twip bounds on the right and bottom. Vertical patterns reach the corners.
    if (dashArray.length) {
      if (edge === "top") x2 -= 0.05;
      else if (edge === "bottom") { x1 = right - 0.05; x2 = left; y1 = y2 = y + 0.05; }
      else {
        y1 = edge === "left" ? bottom + 0.05 : top;
        y2 = edge === "left" ? top : bottom + 0.05;
        if (edge === "right") x1 = x2 = x - 0.05;
      }
    }
    yield {
      x1, x2, y1, y2,
      strokeWidth: border.width, dashArray,
      stroke
    };
  }
}
