import { cosDegrees, fragments, sinDegrees } from "./math.js";
import type { GeometryBudget } from "./geometry-budget.js";
import type { Region, Vec2 } from "./mesh.js";
import { booleanRegion, quantizeRegion, roundPlanarCoordinate, unionRegions } from "./regions.js";

/** Dilate/erode against the boundary's swept band. Constructing the band first
 * avoids inverted contours when an inward offset consumes an entire island. */
export function* offsetRegion(region: Region, distance: number, round: boolean, chamfer: boolean, quality: [number, number, number], budget: GeometryBudget): Generator<void, Region> {
  if (!Number.isFinite(distance)) throw new TypeError("offset distance must be finite");
  region = yield* quantizeRegion(region, budget);
  if (distance === 0 || !region.contours.length) return region;
  const radius = Math.abs(distance), count = fragments(radius, ...quality);
  // An outward offset of a convex island is its joined parallel boundary.
  // It cannot fold across itself, so no swept-band union is needed.
  let convex = distance > 0 && region.contours.length > 0;
  if (convex) for (const contour of region.contours) {
    for (let i = 0; i < contour.length; i++) {
      if (budget.step()) yield;
      const a = contour[i]!, b = contour[(i + 1) % contour.length]!, c = contour[(i + 2) % contour.length]!;
      if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < 0) { convex = false; break; }
    }
    if (!convex) break;
  }
  const outlines: Vec2[][] = [];
  const bands: Region[] = [];
  function* append(contour: Vec2[]): Generator<void> {
    budget.allocate(contour.length, 0);
    const points: Vec2[] = [];
    for (let i = convex ? 1 : 0; i < contour.length; i++) {
      if (budget.step()) yield;
      const point = contour[i]!;
      points.push([roundPlanarCoordinate(point[0]), roundPlanarCoordinate(point[1])]);
    }
    if (convex) for (const point of points) { if (budget.step()) yield; outlines.at(-1)!.push(point); }
    else bands.push({ dimension: 2, contours: [points] });
  }
  for (const contour of region.contours) {
    if (convex) outlines.push([]);
    for (let i = 0; i < contour.length; i++) {
      if (budget.step()) yield;
      const a = contour[i]!, b = contour[(i + 1) % contour.length]!, previous = contour[(i + contour.length - 1) % contour.length]!;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]), priorLength = Math.hypot(a[0] - previous[0], a[1] - previous[1]);
      if (!length || !priorLength) continue;
      const next: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length], prior: Vec2 = [(a[0] - previous[0]) / priorLength, (a[1] - previous[1]) / priorLength];
      const normal: Vec2 = [next[1] * radius, -next[0] * radius];
      // The original region already supplies the other half of the band.
      // Keeping just the affected side avoids arranging overlapping interiors.
      if (!convex) yield* append(distance > 0
        ? [[a[0] + normal[0], a[1] + normal[1]], [b[0] + normal[0], b[1] + normal[1]], b, a]
        : [a, b, [b[0] - normal[0], b[1] - normal[1]], [a[0] - normal[0], a[1] - normal[1]]]);
      if (round) {
        const angle = Math.atan2(prior[0] * next[1] - prior[1] * next[0], prior[0] * next[0] + prior[1] * next[1]) * 180 / Math.PI;
        if (angle * distance < 0) continue;
        const first: Vec2 = [prior[1] * distance, -prior[0] * distance];
        budget.allocate(Math.ceil(Math.abs(angle) * count / 360) + 2, 0);
        const arc: Vec2[] = [a];
        // Start at the incoming edge's normal, advance by the fragment angle,
        // then end exactly at the outgoing normal. A fixed-phase circle leaves
        // small notches between its inscribed chords and the swept edge bands.
        for (let j = 0; j * 360 / count < Math.abs(angle); j++) {
          if (budget.step()) yield;
          const c = cosDegrees(Math.sign(angle) * j * 360 / count), s = sinDegrees(Math.sign(angle) * j * 360 / count);
          arc.push([a[0] + first[0] * c - first[1] * s, a[1] + first[0] * s + first[1] * c]);
        }
        arc.push([a[0] + next[1] * distance, a[1] - next[0] * distance]);
        if (arc.length >= 3) yield* append(arc);
      } else {
        const denominator = prior[0] * next[1] - prior[1] * next[0];
        // Overlapping edge bands already cover the inside of a join. Extending
        // its miter can cross another boundary, especially at a narrow corner.
        if (Math.abs(denominator) < 1e-12 || denominator * distance <= 0) continue;
        const first: Vec2 = [a[0] + prior[1] * distance, a[1] - prior[0] * distance];
        const second: Vec2 = [a[0] + next[1] * distance, a[1] - next[0] * distance];
        const t = ((second[0] - first[0]) * next[1] - (second[1] - first[1]) * next[0]) / denominator;
        const miter: Vec2 = [first[0] + t * prior[0], first[1] + t * prior[1]];
        const extension = Math.sign(t) * radius * Math.tan(Math.acos(Math.max(-1, Math.min(1, prior[0] * next[0] + prior[1] * next[1]))) / 4);
        yield* append(chamfer ? [a, first, [first[0] + extension * prior[0], first[1] + extension * prior[1]], [second[0] - extension * next[0], second[1] - extension * next[1]], second] : [a, first, miter, second]);
      }
    }
  }
  if (convex) {
    const result = yield* booleanRegion("union", { ...region, contours: outlines }, { dimension: 2, contours: [] }, budget, "nonzero");
    return yield* quantizeRegion(result, budget, "intersection");
  }
  const band = yield* unionRegions(bands, budget);
  const result = yield* booleanRegion(distance > 0 ? "union" : "difference", region, band, budget);
  return yield* quantizeRegion(result, budget, "intersection");
}
