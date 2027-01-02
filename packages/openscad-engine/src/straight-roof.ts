import type { GeometryBudget } from "./geometry-budget.js";
import { constructionTolerance, type Mesh, type Region, type Vec2 } from "./mesh.js";
import { triangulateRegion } from "./triangulate.js";
import { booleanRegion, regionArea } from "./regions.js";

interface Edge { normal: Vec2; distance: number }
interface Vertex { point: Vec2; velocity: Vec2 }
interface Wave { edges: Edge[] }

/** Move polygon edges inward at unit speed. Roof faces are the surfaces swept
 * between edge-collapse and reflex-vertex collision events. */
export function* straightRoof(region: Region, budget: GeometryBudget): Generator<void, Mesh> {
  const base = yield* triangulateRegion(region, budget);
  const mesh: Mesh = { dimension: 3, vertices: [...base.vertices], faces: base.faces.map(face => ({ vertices: [...face.vertices].reverse() })) };
  const origin = region.contours[0]?.[0];
  if (!origin) return mesh;
  let scale = 0;
  const waves: Wave[] = [];
  for (const contour of region.contours) {
    const edges: Edge[] = [];
    for (let i = 0; i < contour.length; i++) {
      if (budget.step()) yield;
      const a = contour[i]!, b = contour[(i + 1) % contour.length]!;
      const dx = b[0]-a[0], dy = b[1]-a[1], length = Math.hypot(dx,dy);
      if (!length) continue;
      const normal: Vec2 = [-dy/length,dx/length];
      budget.allocate(1,0);
      edges.push({ normal, distance: normal[0]*(a[0]-origin[0])+normal[1]*(a[1]-origin[1]) });
      scale = Math.max(scale, Math.abs(a[0]-origin[0]), Math.abs(a[1]-origin[1]));
    }
    if (edges.length > 2) waves.push({ edges });
  }
  const tolerance = scale * 1e-10;
  const vertex = (wave: Wave, index: number, time: number): Vertex | undefined => {
    const first = wave.edges[(index+wave.edges.length-1)%wave.edges.length]!, second = wave.edges[index]!;
    const a = first.normal, b = second.normal, det = a[0]*b[1]-a[1]*b[0];
    if (Math.abs(det) < 1e-12) return undefined;
    return { point: [((first.distance+time)*b[1]-a[1]*(second.distance+time))/det,
      (a[0]*(second.distance+time)-(first.distance+time)*b[0])/det],
    velocity: [(b[1]-a[1])/det,(a[0]-b[0])/det] };
  };
  let time = 0;
  while (waves.length) {
    const states: { wave: Wave; vertices: Vertex[] }[] = [];
    for (let w = waves.length-1; w >= 0; w--) {
      const wave = waves[w]!;
      // Collinear neighboring edges describe the same moving supporting line.
      for (let i = wave.edges.length-1; i >= 0 && wave.edges.length > 2; i--) {
        const a = wave.edges[(i+wave.edges.length-1)%wave.edges.length]!, b = wave.edges[i]!;
        if (budget.step()) yield;
        if (Math.abs(a.normal[0]*b.normal[1]-a.normal[1]*b.normal[0]) < 1e-12
          && a.normal[0]*b.normal[0]+a.normal[1]*b.normal[1] > 0) wave.edges.splice(i,1);
      }
      if (wave.edges.length < 3) { waves.splice(w,1); continue; }
      budget.allocate(wave.edges.length,0);
      const vertices = wave.edges.map((_, i) => vertex(wave,i,time));
      if (vertices.some(v => !v)) throw new RangeError("degenerate straight roof wavefront");
      states.push({ wave, vertices: vertices as Vertex[] });
    }
    let event: { dt: number } | undefined;
    for (const { wave, vertices } of states) for (let i = 0; i < vertices.length; i++) {
      if (budget.step(8)) yield;
      const first = vertices[i]!, second = vertices[(i+1)%vertices.length]!, normal = wave.edges[i]!.normal;
      const length = normal[1]*(second.point[0]-first.point[0])-normal[0]*(second.point[1]-first.point[1]);
      const speed = normal[1]*(second.velocity[0]-first.velocity[0])-normal[0]*(second.velocity[1]-first.velocity[1]);
      if (speed < -1e-12) {
        const dt = Math.max(0,-length/speed);
        if (!event || dt < event.dt) event = { dt };
      }
    }
    for (const { wave, vertices } of states) for (let i = 0; i < vertices.length; i++) {
      const incoming = wave.edges[(i+vertices.length-1)%vertices.length]!.normal, outgoing = wave.edges[i]!.normal;
      if (incoming[0]*outgoing[1]-incoming[1]*outgoing[0] >= -1e-12) continue;
      const moving = vertices[i]!;
      for (const target of states) for (let j = 0; j < target.vertices.length; j++) {
        if (budget.step(20)) yield;
        if (target.wave === wave && (j === i || (j+1)%vertices.length === i)) continue;
        const edge = target.wave.edges[j]!, n = edge.normal;
        const speed = n[0]*moving.velocity[0]+n[1]*moving.velocity[1]-1;
        if (speed >= -1e-12) continue;
        const gap = n[0]*moving.point[0]+n[1]*moving.point[1]-edge.distance-time;
        const dt = -gap/speed;
        if (dt < -tolerance || event && dt >= event.dt-tolerance) continue;
        const first = target.vertices[j]!, second = target.vertices[(j+1)%target.vertices.length]!;
        const point: Vec2 = [moving.point[0]+moving.velocity[0]*dt,moving.point[1]+moving.velocity[1]*dt];
        const a = n[1]*(point[0]-first.point[0]-first.velocity[0]*dt)-n[0]*(point[1]-first.point[1]-first.velocity[1]*dt);
        const b = n[1]*(second.point[0]+second.velocity[0]*dt-point[0])-n[0]*(second.point[1]+second.velocity[1]*dt-point[1]);
        if (a >= -tolerance && b >= -tolerance) event = { dt: Math.max(0,dt) };
      }
    }
    if (!event) {
      if (states.length) throw new RangeError("straight roof wavefront has no closing event");
      break;
    }
    const end = time+event.dt;
    for (const { vertices } of states) for (let i = 0; i < vertices.length; i++) {
      if (budget.step(4)) yield;
      const a = vertices[i]!, b = vertices[(i+1)%vertices.length]!;
      budget.allocate(4,1);
      const offset = mesh.vertices.length;
      mesh.vertices.push([a.point[0]+origin[0],a.point[1]+origin[1],time], [b.point[0]+origin[0],b.point[1]+origin[1],time],
        [b.point[0]+b.velocity[0]*event.dt+origin[0],b.point[1]+b.velocity[1]*event.dt+origin[1],end],
        [a.point[0]+a.velocity[0]*event.dt+origin[0],a.point[1]+a.velocity[1]*event.dt+origin[1],end]);
      mesh.faces.push({ vertices: [offset,offset+1,offset+2,offset+3] });
    }
    const points: Vec2[] = [];
    const contours: Vec2[][] = [];
    const supports: Edge[] = [];
    for (const { wave, vertices } of states) {
      budget.allocate(vertices.length,0);
      const contour: Vec2[] = [];
      for (const v of vertices) {
        const point: Vec2 = [v.point[0]+v.velocity[0]*event.dt,v.point[1]+v.velocity[1]*event.dt];
        let shared = point;
        for (const p of points) {
          if (budget.step()) yield;
          if (Math.hypot(p[0]-point[0],p[1]-point[1]) <= tolerance) { shared = p; break; }
        }
        if (shared === point) points.push(point);
        contour.push(shared);
      }
      contours.push(contour); supports.push(...wave.edges);
    }
    // Insert contacts before resolving the contour arrangement. Simultaneous
    // events may collapse several edges or join a hole along an entire ridge.
    const splitContours: Vec2[][] = [];
    for (const contour of contours) {
      const split: Vec2[] = [];
      for (let i = 0; i < contour.length; i++) {
        const a = contour[i]!, b = contour[(i+1)%contour.length]!, dx = b[0]-a[0], dy = b[1]-a[1], length = Math.hypot(dx,dy);
        if (length <= tolerance) continue;
        const contacts: { point: Vec2; distance: number }[] = [{ point: a, distance: 0 }];
        for (const p of points) {
          if (budget.step(4)) yield;
          const distance = ((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length;
          if (distance > tolerance && distance < length-tolerance && Math.abs((p[0]-a[0])*dy-(p[1]-a[1])*dx) <= tolerance*length) contacts.push({ point: p, distance });
        }
        contacts.sort((a,b)=>a.distance-b.distance);
        split.push(...contacts.map(c=>c.point));
      }
      if (split.length > 2 && Math.abs(regionArea(split)) > tolerance*tolerance) { budget.allocate(split.length,0); splitContours.push(split); }
    }
    const resolved = yield* booleanRegion("union", { dimension: 2, contours: splitContours }, { dimension: 2, contours: [] }, budget, "nonzero");
    waves.length = 0;
    for (const contour of resolved.contours) {
      const edges: Edge[] = [];
      for (let i = 0; i < contour.length; i++) {
        const a = contour[i]!, b = contour[(i+1)%contour.length]!;
        let support: Edge | undefined;
        for (const edge of supports) {
          if (budget.step(4)) yield;
          const n = edge.normal;
          if (n[1]*(b[0]-a[0])-n[0]*(b[1]-a[1]) <= 0) continue;
          if (Math.abs(n[0]*a[0]+n[1]*a[1]-edge.distance-end) > tolerance || Math.abs(n[0]*b[0]+n[1]*b[1]-edge.distance-end) > tolerance) continue;
          support = edge;
          break;
        }
        if (!support) throw new RangeError("straight roof wavefront lost its supporting edge");
        if (edges[edges.length-1] !== support) edges.push(support);
      }
      if (edges.length > 2) waves.push({ edges });
    }
    time = end;
  }
  constructionTolerance.set(mesh.vertices,tolerance);
  return mesh;
}
