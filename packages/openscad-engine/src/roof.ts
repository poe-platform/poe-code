import { booleanMesh } from "./csg.js";
import { linearExtrude } from "./extrude.js";
import type { GeometryBudget } from "./geometry-budget.js";
import { hull3 } from "./hull.js";
import { fragments } from "./math.js";
import type { Mesh, Region, Vec2, Vec3 } from "./mesh.js";
import { booleanRegion } from "./regions.js";

/** Inscribed circles meeting a corner and two other boundary features are
 * the vertices of its Voronoi cell. Work in coordinates relative to the corner. */
function* cornerDirections(origin: Vec2, start: Vec2, end: Vec2, region: Region, height: number, quality: [number, number, number], budget: GeometryBudget): Generator<void, Vec2[]> {
  const edges: { a: Vec2; b: Vec2; length: number; direction: Vec2 }[] = [];
  const features: { normal: Vec3; offset: number; edge?: number }[] = [];
  for (const contour of region.contours) for (let i = 0; i < contour.length; i++) {
    if (budget.step()) yield;
    const a = contour[i]!, b = contour[(i + 1) % contour.length]!, previous = contour[(i + contour.length - 1) % contour.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) continue;
    const direction: Vec2 = [(b[0]-a[0])/length, (b[1]-a[1])/length], normal: Vec3 = [-direction[1], direction[0], -1];
    budget.allocate(1, 0);
    edges.push({ a, b, length, direction });
    features.push({ normal, offset: normal[0]*(a[0]-origin[0]) + normal[1]*(a[1]-origin[1]), edge: edges.length - 1 });
    if ((a[0]-previous[0])*(b[1]-a[1]) - (a[1]-previous[1])*(b[0]-a[0]) < 0 && a !== origin) {
      const x = a[0]-origin[0], y = a[1]-origin[1], length = Math.hypot(x,y);
      if (length) { budget.allocate(1, 0); features.push({ normal: [x/length,y/length,0], offset: length/2 }); }
    }
  }
  budget.allocate(2, 0);
  const directions: Vec2[] = [start,end];
  const angle = (point: Vec2): number => {
    let result = Math.atan2(start[0]*point[1]-start[1]*point[0],start[0]*point[0]+start[1]*point[1]);
    if (result > 1e-12) result -= Math.PI*2;
    return result;
  };
  const sweep = angle(end), tolerance = height * 1e-10;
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

/** Sweep each boundary inward with height, retaining the solid below the roof. */
export function* roofRegion(region: Region, method: "straight" | "voronoi", quality: [number, number, number], budget: GeometryBudget): Generator<void, Mesh> {
  region = yield* booleanRegion("union", region, { dimension: 2, contours: [] }, budget);
  const low: Vec2 = [Infinity, Infinity], high: Vec2 = [-Infinity, -Infinity];
  for (const contour of region.contours) for (const point of contour) {
    if (budget.step()) yield;
    for (const axis of [0, 1] as const) { low[axis] = Math.min(low[axis], point[axis]); high[axis] = Math.max(high[axis], point[axis]); }
  }
  const height = Math.min(high[0] - low[0], high[1] - low[1]);
  if (!(height > 0)) return { dimension: 3, vertices: [], faces: [] };
  let result = yield* linearExtrude(region, height, [0,0,1], false, 0, 1, [1,1], 0, quality, budget);
  for (const contour of region.contours) for (let i = 0; i < contour.length; i++) {
    if (budget.step()) yield;
    const a = contour[i]!, b = contour[(i + 1) % contour.length]!, previous = contour[(i + contour.length - 1) % contour.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]), priorLength = Math.hypot(a[0] - previous[0], a[1] - previous[1]);
    if (!length || !priorLength) continue;
    const next: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length], prior: Vec2 = [(a[0] - previous[0]) / priorLength, (a[1] - previous[1]) / priorLength];
    const normal: Vec2 = [next[1] * height, -next[0] * height];
    const band = yield* hull3([[a[0],a[1],0], [b[0],b[1],0],
      [a[0]+normal[0],a[1]+normal[1],height], [b[0]+normal[0],b[1]+normal[1],height],
      [a[0]-normal[0],a[1]-normal[1],height], [b[0]-normal[0],b[1]-normal[1],height]], budget);
    result = yield* booleanMesh("difference", result, band, budget);
    const cross = prior[0] * next[1] - prior[1] * next[0];
    if (cross >= -1e-12) continue;
    if (method === "voronoi") {
      const directions = yield* cornerDirections(a, [-prior[1],prior[0]], [-next[1],next[0]], region, height, quality, budget);
      budget.allocate(directions.length + 2, 0);
      const points: Vec3[] = [[a[0],a[1],0],[a[0],a[1],height]];
      for (const direction of directions) {
        if (budget.step()) yield;
        points.push([a[0]+height*direction[0],a[1]+height*direction[1],height]);
      }
      const corner = yield* hull3(points, budget);
      result = yield* booleanMesh("difference", result, corner, budget);
      continue;
    }
    const first: Vec2 = [a[0] - prior[1] * height, a[1] + prior[0] * height];
    const second: Vec2 = [a[0] - next[1] * height, a[1] + next[0] * height];
    const t = ((second[0] - first[0]) * next[1] - (second[1] - first[1]) * next[0]) / cross;
    const corner = yield* hull3([[a[0],a[1],0], [a[0],a[1],height], [first[0],first[1],height],
      [first[0]+t*prior[0],first[1]+t*prior[1],height], [second[0],second[1],height]], budget);
    result = yield* booleanMesh("difference", result, corner, budget);
  }
  return result;
}
