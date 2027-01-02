import type { GeometryBudget } from "./geometry-budget.js";
import { fragments } from "./math.js";
import { constructionTolerance, type Mesh, type Region, type Vec2, type Vec3 } from "./mesh.js";
import { booleanRegion, regionArea } from "./regions.js";
import { triangulateRegion } from "./triangulate.js";

/** Inscribed circles meeting a corner and two other boundary features are
 * the vertices of its Voronoi cell. Work in coordinates relative to the corner. */
function* cornerDirections(origin: Vec2, start: Vec2, end: Vec2, region: Region, height: number, quality: [number, number, number], budget: GeometryBudget): Generator<void, Vec2[]> {
  const edges: { a: Vec2; b: Vec2; length: number; direction: Vec2 }[] = [];
  const features: { normal: Vec3; offset: number; edge?: number }[] = [];
  const tolerance = height * 1e-10;
  const inSector = (x: number, y: number): boolean => start[0]*y-start[1]*x <= 1e-12 && x*end[1]-y*end[0] <= 1e-12;
  for (const contour of region.contours) for (let i = 0; i < contour.length; i++) {
    if (budget.step(20)) yield;
    const a = contour[i]!, b = contour[(i + 1) % contour.length]!, previous = contour[(i + contour.length - 1) % contour.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) continue;
    const direction: Vec2 = [(b[0]-a[0])/length, (b[1]-a[1])/length], normal: Vec3 = [-direction[1], direction[0], -1];
    budget.allocate(1, 0);
    edges.push({ a, b, length, direction });
    // The center is origin + radius * u, where u lies in this corner's
    // sector. Discard features whose circle contact is impossible there.
    const offset = normal[0]*(a[0]-origin[0]) + normal[1]*(a[1]-origin[1]);
    const minimum = inSector(-normal[0], -normal[1]) ? -1
      : Math.min(normal[0]*start[0]+normal[1]*start[1], normal[0]*end[0]+normal[1]*end[1]);
    if (a !== origin && b !== origin && offset <= tolerance && -offset <= height*(1-minimum)+tolerance) {
      features.push({ normal, offset, edge: edges.length - 1 });
    }
    if ((a[0]-previous[0])*(b[1]-a[1]) - (a[1]-previous[1])*(b[0]-a[0]) < 0 && a !== origin) {
      const x = a[0]-origin[0], y = a[1]-origin[1], length = Math.hypot(x,y);
      if (length) {
        const nx = x/length, ny = y/length;
        const maximum = inSector(nx, ny) ? 1 : Math.max(nx*start[0]+ny*start[1], nx*end[0]+ny*end[1]);
        if (maximum > 0 && length/2 <= height*maximum+tolerance) {
          budget.allocate(1, 0); features.push({ normal: [nx,ny,0], offset: length/2 });
        }
      }
    }
  }
  budget.allocate(2, 0);
  const directions: Vec2[] = [start,end];
  const angle = (point: Vec2): number => {
    let result = Math.atan2(start[0]*point[1]-start[1]*point[0],start[0]*point[0]+start[1]*point[1]);
    if (result > 1e-12) result -= Math.PI*2;
    return result;
  };
  const sweep = angle(end);
  for (let i = 0; i < features.length; i++) for (let j = i + 1; j < features.length; j++) {
    if (budget.step(20)) yield;
    const first = features[i]!, second = features[j]!, a = first.normal, b = second.normal;
    const direction: Vec3 = [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
    let fixed = 0;
    for (let k = 1; k < 3; k++) if (Math.abs(direction[k]!) > Math.abs(direction[fixed]!)) fixed = k;
    if (Math.abs(direction[fixed]!) < 1e-12) continue;
    const x = (fixed+1)%3, y = (fixed+2)%3, divisor = a[x]!*b[y]!-a[y]!*b[x]!;
    const base: Vec3 = [0,0,0];
    base[x] = (first.offset*b[y]!-a[y]!*second.offset)/divisor;
    base[y] = (a[x]!*second.offset-first.offset*b[x]!)/divisor;
    const scale = Math.max(...direction.map(Math.abs));
    for (const axis of [0,1,2] as const) direction[axis] /= scale;
    const A = direction[0]**2 + direction[1]**2 - direction[2]**2;
    const B = 2*(base[0]*direction[0]+base[1]*direction[1]-base[2]*direction[2]);
    const C = base[0]**2 + base[1]**2 - base[2]**2;
    const roots: number[] = [];
    if (Math.abs(A) < 1e-12) { if (B !== 0) roots.push(-C/B); }
    else {
      const discriminant = B*B-4*A*C;
      if (discriminant < -Number.EPSILON*32*(B*B+Math.abs(4*A*C))) continue;
      const q = -.5*(B+(B < 0 ? -1 : 1)*Math.sqrt(Math.max(0,discriminant)));
      if (q) roots.push(q/A,C/q); else roots.push(-B/(2*A));
    }
    for (const t of roots) {
      const radius = base[2]+t*direction[2];
      if (!(radius > tolerance && radius <= height)) continue;
      const dx = base[0]+t*direction[0], dy = base[1]+t*direction[1], unit: Vec2 = [dx/radius,dy/radius];
      if (Math.abs(Math.hypot(dx,dy)-radius) > tolerance) continue;
      let contacts = true;
      for (const feature of [first,second]) if (feature.edge !== undefined) {
        const edge = edges[feature.edge]!, projection = (origin[0]+dx-edge.a[0])*edge.direction[0]+(origin[1]+dy-edge.a[1])*edge.direction[1];
        if (projection < -tolerance || projection > edge.length+tolerance) contacts = false;
      }
      if (!contacts) continue;
      const turn = angle(unit);
      if (turn > 1e-12 || turn < sweep-1e-12) continue;
      const center: Vec2 = [origin[0]+dx,origin[1]+dy];
      let valid = true, inside = false;
      for (const edge of edges) {
        if (budget.step(8)) yield;
        const x = center[0]-edge.a[0], y = center[1]-edge.a[1], distance = Math.max(0,Math.min(edge.length,x*edge.direction[0]+y*edge.direction[1]));
        if (Math.hypot(x-distance*edge.direction[0],y-distance*edge.direction[1]) < radius-tolerance) { valid = false; break; }
        if ((edge.a[1]>center[1]) !== (edge.b[1]>center[1]) && center[0] < (edge.b[0]-edge.a[0])*(center[1]-edge.a[1])/(edge.b[1]-edge.a[1])+edge.a[0]) inside = !inside;
      }
      if (valid && inside) { budget.allocate(1,0); directions.push(unit); }
    }
  }
  directions.sort((a,b)=>angle(b)-angle(a));
  const unique = directions.filter((point,i)=>i===0 || Math.abs(angle(point)-angle(directions[i-1]!))>1e-10);
  const sampled: Vec2[] = [];
  for (let i = 0; i + 1 < unique.length; i++) {
    const from = unique[i]!, to = unique[i+1]!, middle: Vec2 = [from[0]+to[0],from[1]+to[1]];
    const length = Math.hypot(...middle); middle[0] /= length; middle[1] /= length;
    let nearest: typeof features[number] | undefined, distance = Infinity;
    for (const feature of features) {
      if (budget.step()) yield;
      const radius = feature.offset/(feature.normal[0]*middle[0]+feature.normal[1]*middle[1]+feature.normal[2]);
      if (!(radius > tolerance && radius < distance)) continue;
      if (feature.edge !== undefined) {
        const edge = edges[feature.edge]!, projection = (origin[0]+middle[0]*radius-edge.a[0])*edge.direction[0]+(origin[1]+middle[1]*radius-edge.a[1])*edge.direction[1];
        if (projection < -tolerance || projection > edge.length+tolerance) continue;
      }
      nearest = feature; distance = radius;
    }
    sampled.push(from);
    // Corner/corner ridges remain straight. Corner/segment ridges are
    // parabolas, sampled in the segment's coordinate rather than by angle.
    if (!nearest || nearest.edge === undefined) continue;
    const n = nearest.normal, tangent: Vec2 = [n[1],-n[0]], d = nearest.offset;
    const parameter = (unit: Vec2): number => {
      const radius = d/(n[0]*unit[0]+n[1]*unit[1]+n[2]);
      return radius*(unit[0]*tangent[0]+unit[1]*tangent[1]);
    };
    const point = (u: number): Vec2 => {
      const v = (d*d-u*u)/(2*d);
      const x = tangent[0]*u+n[0]*v, y = tangent[1]*u+n[1]*v, radius = Math.hypot(x,y);
      return [x/radius,y/radius];
    };
    let u = parameter(from); const end = parameter(to);
    const count = fragments(distance, ...quality);
    const limit = quality[0] > 0 ? 2*Math.PI/count : Math.max(.01,quality[1])*Math.PI/180;
    const segmentSize = quality[0] > 0 ? Infinity : Math.max(.01,quality[2]);
    while (u !== end && count) {
      let next = end;
      while (Math.abs(Math.atan(next/Math.abs(d))-Math.atan(u/Math.abs(d))) > limit
        || Math.hypot(next-u, (next*next-u*u)/(2*d)) > segmentSize) {
        if (budget.step()) yield;
        const half = (u+next)/2;
        if (half === u || half === next) break;
        next = half;
      }
      if (next === end || next === u) break;
      if (budget.step()) yield;
      budget.allocate(1,0); sampled.push(point(next)); u = next;
    }
  }
  sampled.push(unique[unique.length-1]!);
  return sampled;
}

interface RoofPatch {
  contour: Vec2[];
  origin: Vec2;
  gradient: Vec2;
  min: Vec2;
  max: Vec2;
}

function clipPatch(contour: Vec2[], origin: Vec2, gradient: Vec2, offset: number, roundoff = 0): Vec2[] {
  const result: Vec2[] = [];
  if (!contour.length) return result;
  const side = (point: Vec2): number => {
    const value = gradient[0] * (point[0] - origin[0]) + gradient[1] * (point[1] - origin[1]) + offset;
    const error = roundoff + Number.EPSILON * 16 * (Math.abs(gradient[0]) * (Math.abs(point[0]) + Math.abs(origin[0]))
      + Math.abs(gradient[1]) * (Math.abs(point[1]) + Math.abs(origin[1])) + Math.abs(offset));
    return Math.abs(value) <= error ? 0 : value;
  };
  let previous = contour[contour.length - 1]!;
  let before = side(previous);
  for (const point of contour) {
    const after = side(point);
    if (before < 0 && after > 0 || before > 0 && after < 0) {
      const t = before / (before - after);
      result.push([previous[0] + (point[0] - previous[0]) * t, previous[1] + (point[1] - previous[1]) * t]);
    }
    if (after <= 0) result.push(point);
    previous = point; before = after;
  }
  return result;
}

/** Keep the lowest boundary surface over each part of the profile. All roof
 * domains and cuts are convex, so they can be clipped without solid CSG. */
function* meshRoof(region: Region, patches: RoofPatch[], budget: GeometryBudget): Generator<void, Mesh> {
  let precision = 0;
  const slope = Math.max(1, ...patches.map(patch => Math.hypot(1, ...patch.gradient)));
  const hasArea = (contour: Vec2[], scale: number): boolean => {
    if (contour.length < 3) return false;
    const area = Math.abs(regionArea(contour));
    if (area > scale * scale * Number.EPSILON * 32) return true;
    // A discarded roundoff cell contributes its size to mesh accuracy.
    // Retaining that displacement lets neighboring patches share a seam.
    let longest = 0;
    for (let i = 0; i < contour.length; i++) {
      const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
      longest = Math.max(longest, Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    if (longest) precision = Math.max(precision, Math.min(longest, 2 * Math.sqrt(area)) * slope);
    return false;
  };
  const cap = yield* triangulateRegion(region, budget);
  const result: Mesh = { dimension: 3, vertices: [...cap.vertices], faces: cap.faces.map(face => ({ vertices: [...face.vertices].reverse() })) };
  const triangles = cap.faces.map(face => {
    const contour: Vec2[] = face.vertices.map(i => [cap.vertices[i]![0], cap.vertices[i]![1]]);
    return { contour, min: [Math.min(...contour.map(p => p[0])), Math.min(...contour.map(p => p[1]))],
      max: [Math.max(...contour.map(p => p[0])), Math.max(...contour.map(p => p[1]))] };
  });
  for (let i = 0; i < patches.length; i++) {
    const patch = patches[i]!, scale = Math.max(patch.max[0] - patch.min[0], patch.max[1] - patch.min[1]);
    let pieces = [patch.contour];
    for (let j = 0; j < patches.length && pieces.length; j++) {
      if (budget.step()) yield;
      if (i === j) continue;
      const other = patches[j]!;
      // A boundary vertex's strip and corner fan meet only along their edges.
      if (other.origin === patch.origin) continue;
      if (other.min[0] >= patch.max[0] || other.max[0] <= patch.min[0]
        || other.min[1] >= patch.max[1] || other.max[1] <= patch.min[1]) continue;
      const gradient: Vec2 = [other.gradient[0] - patch.gradient[0], other.gradient[1] - patch.gradient[1]];
      const offset = other.gradient[0] * (patch.origin[0] - other.origin[0]) + other.gradient[1] * (patch.origin[1] - other.origin[1]);
      let contour: Vec2[];
      if (Math.hypot(...gradient) < 1e-12 && Math.abs(offset) < 1e-12) {
        if (j > i) continue;
        contour = other.contour;
      } else {
        const roundoff = Number.EPSILON * 32 * (Math.abs(other.gradient[0]) * (Math.abs(patch.origin[0]) + Math.abs(other.origin[0]))
          + Math.abs(other.gradient[1]) * (Math.abs(patch.origin[1]) + Math.abs(other.origin[1])));
        contour = clipPatch(other.contour, patch.origin, gradient, offset, roundoff);
      }
      const patchSign = Math.sign(regionArea(patch.contour));
      for (let k = 0; k < patch.contour.length && contour.length; k++) {
        if (budget.step(contour.length)) yield;
        const a = patch.contour[k]!, b = patch.contour[(k + 1) % patch.contour.length]!;
        contour = clipPatch(contour, a, [patchSign * (b[1] - a[1]), patchSign * (a[0] - b[0])], 0);
      }
      if (!hasArea(contour, scale)) continue;
      const sign = Math.sign(regionArea(contour)), retained: Vec2[][] = [];
      for (let inside of pieces) {
        let intersection = inside;
        for (let k = 0; k < contour.length && hasArea(intersection, scale); k++) {
          if (budget.step(intersection.length)) yield;
          const a = contour[k]!, b = contour[(k + 1) % contour.length]!;
          intersection = clipPatch(intersection, a, [sign * (b[1] - a[1]), sign * (a[0] - b[0])], 0);
        }
        if (!hasArea(intersection, scale)) { retained.push(inside); continue; }
        for (let k = 0; k < contour.length && hasArea(inside, scale); k++) {
          if (budget.step(inside.length)) yield;
          const a = contour[k]!, b = contour[(k + 1) % contour.length]!;
          const normal: Vec2 = [sign * (b[1] - a[1]), sign * (a[0] - b[0])];
          if (normal[0] === 0 && normal[1] === 0) continue;
          const outside = clipPatch(inside, a, [-normal[0], -normal[1]], 0);
          if (hasArea(outside, scale)) { budget.allocate(outside.length, 0); retained.push(outside); }
          inside = clipPatch(inside, a, normal, 0);
        }
      }
      pieces = retained;
    }
    for (const piece of pieces) for (const triangle of triangles) {
      if (budget.step()) yield;
      if (triangle.min[0]! >= patch.max[0] || triangle.max[0]! <= patch.min[0]
        || triangle.min[1]! >= patch.max[1] || triangle.max[1]! <= patch.min[1]) continue;
      let contour = piece;
      const sign = Math.sign(regionArea(triangle.contour));
      for (let k = 0; k < triangle.contour.length && contour.length; k++) {
        if (budget.step(contour.length)) yield;
        const a = triangle.contour[k]!, b = triangle.contour[(k + 1) % triangle.contour.length]!;
        contour = clipPatch(contour, a, [sign * (b[1] - a[1]), sign * (a[0] - b[0])], 0);
      }
      if (!hasArea(contour, scale)) continue;
      if (regionArea(contour) < 0) contour.reverse();
      budget.allocate(contour.length, 1);
      const vertices: number[] = [];
      for (const point of contour) {
        if (budget.step()) yield;
        vertices.push(result.vertices.length);
        result.vertices.push([point[0], point[1], Math.max(0, patch.gradient[0] * (point[0] - patch.origin[0]) + patch.gradient[1] * (point[1] - patch.origin[1]))]);
      }
      result.faces.push({ vertices });
    }
  }
  if (precision) constructionTolerance.set(result.vertices, precision);
  return result;
}

/** Sweep each boundary inward with height, retaining the solid below the roof. */
export function* roofRegion(region: Region, method: "straight" | "voronoi", quality: [number, number, number], budget: GeometryBudget): Generator<void, Mesh> {
  region = yield* booleanRegion("union", region, { dimension: 2, contours: [] }, budget);
  // Separate islands cannot constrain one another's roof. Keep each hole
  // with its smallest containing island before constructing any cutters.
  const islands: { contours: Vec2[][]; area: number }[] = [], holes: Vec2[][] = [];
  for (const contour of region.contours) {
    if (budget.step(contour.length)) yield;
    const area = regionArea(contour);
    if (area > 0) islands.push({ contours: [contour], area });
    else holes.push(contour);
  }
  if (islands.length > 1) {
    islands.sort((a, b) => a.area - b.area);
    for (const hole of holes) {
      const point = hole[0]!;
      for (const island of islands) {
        const contour = island.contours[0]!;
        let inside = false;
        for (let i = 0; i < contour.length; i++) {
          if (budget.step()) yield;
          const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
          if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
        }
        if (inside) { island.contours.push(hole); break; }
      }
    }
    const result: Mesh = { dimension: 3, vertices: [], faces: [] };
    for (const island of islands) {
      const part = yield* roofRegion({ ...region, contours: island.contours }, method, quality, budget);
      budget.allocate(part.vertices.length, part.faces.length);
      const precision = constructionTolerance.get(part.vertices);
      if (precision) constructionTolerance.set(result.vertices, Math.max(precision, constructionTolerance.get(result.vertices) ?? 0));
      const offset = result.vertices.length;
      for (const point of part.vertices) { if (budget.step()) yield; result.vertices.push(point); }
      for (const face of part.faces) {
        if (budget.step(face.vertices.length)) yield;
        result.faces.push({ ...face, vertices: face.vertices.map(index => index + offset) });
      }
    }
    return result;
  }
  const low: Vec2 = [Infinity, Infinity], high: Vec2 = [-Infinity, -Infinity];
  for (const contour of region.contours) for (const point of contour) {
    if (budget.step()) yield;
    for (const axis of [0, 1] as const) { low[axis] = Math.min(low[axis], point[axis]); high[axis] = Math.max(high[axis], point[axis]); }
  }
  const height = Math.min(high[0] - low[0], high[1] - low[1]);
  if (!(height > 0)) return { dimension: 3, vertices: [], faces: [] };
  const patches: RoofPatch[] = [];
  const add = (contour: Vec2[], gradient: Vec2, origin: Vec2): void => {
    budget.allocate(contour.length, 1);
    patches.push({ contour, gradient, origin,
      min: [Math.min(...contour.map(p => p[0])), Math.min(...contour.map(p => p[1]))],
      max: [Math.max(...contour.map(p => p[0])), Math.max(...contour.map(p => p[1]))] });
  };
  for (const contour of region.contours) for (let i = 0; i < contour.length; i++) {
    if (budget.step()) yield;
    const a = contour[i]!, b = contour[(i + 1) % contour.length]!, previous = contour[(i + contour.length - 1) % contour.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]), priorLength = Math.hypot(a[0] - previous[0], a[1] - previous[1]);
    if (!length || !priorLength) continue;
    const next: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length], prior: Vec2 = [(a[0] - previous[0]) / priorLength, (a[1] - previous[1]) / priorLength];
    const normal: Vec2 = [-next[1], next[0]];
    add([a, b, [b[0] + height * normal[0], b[1] + height * normal[1]], [a[0] + height * normal[0], a[1] + height * normal[1]]], normal, a);
    const cross = prior[0] * next[1] - prior[1] * next[0];
    if (cross >= -1e-12) continue;
    if (method === "voronoi") {
      const directions = yield* cornerDirections(a, [-prior[1],prior[0]], [-next[1],next[0]], region, height, quality, budget);
      for (let j = 0; j + 1 < directions.length; j++) {
        if (budget.step()) yield;
        const first = directions[j]!, second = directions[j + 1]!, cross = first[0] * second[1] - first[1] * second[0];
        if (Math.abs(cross) < 1e-12) continue;
        add([a, [a[0] + height * first[0], a[1] + height * first[1]], [a[0] + height * second[0], a[1] + height * second[1]]],
          [(first[0] + second[0]) / (1 + first[0] * second[0] + first[1] * second[1]),
            (first[1] + second[1]) / (1 + first[0] * second[0] + first[1] * second[1])], a);
      }
      continue;
    }
    const first: Vec2 = [a[0] - prior[1] * height, a[1] + prior[0] * height];
    const second: Vec2 = [a[0] - next[1] * height, a[1] + next[0] * height];
    const t = ((second[0] - first[0]) * next[1] - (second[1] - first[1]) * next[0]) / cross;
    const intersection: Vec2 = [first[0] + t * prior[0], first[1] + t * prior[1]];
    add([a, first, intersection], [-prior[1], prior[0]], a);
    add([a, intersection, second], normal, a);
  }
  return yield* meshRoof(region, patches, budget);
}
