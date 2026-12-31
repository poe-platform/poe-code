import fontData from "./default-font.json" with { type: "json" };
import { TrueTypeFont, type FontPoint } from "./truetype.js";
import type { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";
import { booleanRegion, unionRegions } from "./regions.js";
import { fragments } from "./math.js";

let defaultFont: TrueTypeFont | undefined;

export interface TextParameters {
  text: string;
  size: number;
  spacing: number;
  halign: string;
  valign: string;
  direction: string;
  font: string;
  quality: [number, number, number];
}

export function* textRegion(parameters: TextParameters, fonts: readonly TrueTypeFont[], budget: GeometryBudget): Generator<void, Region> {
  let result: Region = { dimension: 2, contours: [] };
  if (!parameters.text || !Number.isFinite(parameters.size) || parameters.size <= 0) return result;
  budget.allocate(parameters.text.length, 0);
  defaultFont ??= new TrueTypeFont(Uint8Array.from(atob(fontData.base64), character => character.charCodeAt(0)));
  const [family = "", ...attributes] = parameters.font.toLowerCase().split(":");
  const style = attributes.find(attribute => attribute.startsWith("style="))?.slice(6) ?? "regular";
  const matches = fonts.filter(font => font.family.toLowerCase() === family);
  const font = matches.find(font => font.style.toLowerCase() === style) ?? matches[0] ?? defaultFont, scale = parameters.size;
  // Native outlines use a fixed normalized font size and a 1e-5 coordinate
  // grid before scaling to the requested text size. Advances use the full em.
  const outlineUnit = 1.3888 / font.unitsPerEm;
  const metricUnit = 100 / 72 / font.unitsPerEm;
  const quantize = (value: number): number => Math.round(value * 100000) / 100000;
  const steps = Math.max(2, Math.ceil(fragments(parameters.size, ...parameters.quality) / 8));
  let advance = 0, previous = 0, minX = Infinity, maxX = -Infinity;
  const vertical = parameters.direction === "ttb" || parameters.direction === "btt";
  const characters = [...parameters.text.normalize("NFC")];
  const glyphs: Region[] = [];
  if (parameters.direction === "rtl" || parameters.direction === "btt") characters.reverse();
  for (const character of characters) {
    if (budget.step()) yield;
    const glyph = font.glyphId(character.codePointAt(0)!);
    if (!vertical) advance += quantize(font.kerning(previous, glyph) * metricUnit) * scale;
    const metrics = vertical ? font.verticalMetrics(glyph) : undefined;
    const offsetX = vertical ? -quantize(font.advance(glyph) * metricUnit / 2) * scale : advance;
    const offsetY = metrics ? -advance - quantize(metrics.originY * metricUnit) * scale : 0;
    const contours: Vec2[][] = [];
    for (const points of yield* font.outline(glyph, budget)) {
      if (!points.length) continue;
      for (const point of points) { point.x = quantize(point.x * outlineUnit); point.y = quantize(point.y * outlineUnit); }
      const first = points[0]!, last = points.at(-1)!;
      const midpoint = (a: FontPoint, b: FontPoint): FontPoint => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
      const start = first.on ? first : last.on ? last : midpoint(first, last);
      let current = start, index = first.on ? 1 : 0;
      const contour: Vec2[] = [];
      const append = (x: number, y: number): void => { budget.allocate(1, 0); contour.push([offsetX + x * scale, offsetY + y * scale]); };
      append(start.x, start.y);
      while (index < points.length + (first.on ? 1 : 0)) {
        if (budget.step()) yield;
        const point = points[index % points.length]!;
        if (point.on) { append(point.x, point.y); current = point; index++; }
        else {
          const next = points[(index + 1) % points.length]!, end = next.on ? next : midpoint(point, next);
          for (let i = 1; i <= steps; i++) {
            if (budget.step()) yield;
            const t = i / steps, u = 1 - t;
            append(u * u * current.x + 2 * u * t * point.x + t * t * end.x, u * u * current.y + 2 * u * t * point.y + t * t * end.y);
          }
          current = end; index += next.on ? 2 : 1;
        }
      }
      if (contour.length > 1 && contour[0]![0] === contour.at(-1)![0] && contour[0]![1] === contour.at(-1)![1]) contour.pop();
      if (contour.length >= 3) contours.push(contour);
    }
    glyphs.push(yield* booleanRegion("union", { dimension: 2, contours: [] }, { dimension: 2, contours }, budget, "nonzero"));
    if (metrics && contours.length) {
      // Native layout aligns the outward-rounded glyph metric box, which is
      // coarser than the outline coordinates used for the actual geometry.
      minX = Math.min(minX, offsetX + Math.floor(metrics.minX * outlineUnit / 0.00064) * 0.00064 * scale);
      maxX = Math.max(maxX, offsetX + Math.ceil(metrics.maxX * outlineUnit / 0.00064) * 0.00064 * scale);
    }
    advance += quantize((metrics?.advance ?? font.advance(glyph)) * metricUnit) * scale * parameters.spacing; previous = glyph;
  }
  result = yield* unionRegions(glyphs, budget);
  let minY = Infinity, maxY = -Infinity;
  for (const contour of result.contours) for (const point of contour) { minY = Math.min(minY, point[1]); maxY = Math.max(maxY, point[1]); }
  const dx = vertical
    ? parameters.halign === "left" ? -minX : parameters.halign === "right" ? -maxX : 0
    : parameters.halign === "center" ? -advance / 2 : parameters.halign === "right" ? -advance : 0;
  const dy = vertical
    ? parameters.valign === "center" ? advance / 2 : parameters.valign === "bottom" ? advance : 0
    : parameters.valign === "center" ? -(minY + maxY) / 2 : parameters.valign === "top" ? -maxY : parameters.valign === "bottom" ? -minY : 0;
  for (const contour of result.contours) for (const point of contour) { if (budget.step()) yield; point[0] += dx; point[1] += dy; }
  return result;
}
