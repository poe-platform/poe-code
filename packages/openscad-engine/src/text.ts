import { OpenTypeFont, type FontPoint } from "./opentype.js";
import type { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";
import { booleanRegion } from "./regions.js";
import { fragments } from "./math.js";

import { layoutText, selectTextFont, type TextParameters } from "./text-layout.js";

export function* textRegion(parameters: TextParameters & { quality: [number, number, number] }, fonts: readonly OpenTypeFont[], budget: GeometryBudget): Generator<void, Region> {
  const font = yield* selectTextFont(parameters.font, fonts, () => budget.step()), scale = parameters.size;
  const layout = yield* layoutText(parameters, font, () => budget.step(), count => budget.allocate(count, 0));
  const outlineUnit = font.outlineUnit;
  const quantize = (value: number): number => Math.round(value * 100000) / 100000;
  const steps = Math.max(2, Math.floor(fragments(parameters.size, ...parameters.quality) / 8) + 1);
  const firstGlyph: Region = { dimension: 2, contours: [] }, followingGlyphs: Region = { dimension: 2, contours: [] };
  for (const placement of layout.glyphs) {
    const glyph = placement.id;
    const offsetX = placement.x + layout.offset[0], offsetY = placement.y + layout.offset[1];
    if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) continue;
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
        else if (point.cubic) {
          const next = points[index + 1], end = points[index + 2];
          if (!next?.cubic || !end?.on) throw new TypeError("invalid cubic font contour");
          for (let i = 1; i <= steps; i++) {
            if (budget.step()) yield;
            const t = i / steps, u = 1 - t;
            append(u ** 3 * current.x + 3 * u * u * t * point.x + 3 * u * t * t * next.x + t ** 3 * end.x,
              u ** 3 * current.y + 3 * u * u * t * point.y + 3 * u * t * t * next.y + t ** 3 * end.y);
          }
          current = end; index += 3;
        } else {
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
    const destination = firstGlyph.contours.length ? followingGlyphs : firstGlyph;
    for (const contour of contours) { if (budget.step()) yield; destination.contours.push(contour); }
  }
  // Native text uses its first nonempty glyph as the subject and the remaining
  // outlines as one nonzero-winding operand. Preserve their original winding.
  return yield* booleanRegion("union", firstGlyph, followingGlyphs, budget, "nonzero");
}
