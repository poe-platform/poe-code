import { expect, test } from "vitest";
import { GeometryBudget } from "./geometry-budget.js";
import { conformMesh, triangulateFace, weldMesh } from "./topology.js";
import { faceTolerance, type Face, type Mesh, type Vec3 } from "./mesh.js";

test.each([4e-10, -4e-10, 4e-7])("conforms an existing boundary path with roundoff %s", offset => {
  const mesh: Mesh = {
    dimension: 3,
    vertices: [[0,0,0], [1,0,0], [0,1,0], [0,0,1], [0.25,offset,0], [0.5,offset,0]],
    faces: [[0,2,1], [0,4,1,3], [0,3,2], [1,2,3]].map(vertices => ({ vertices })),
  };
  const execution = conformMesh(mesh, new GeometryBudget({}));
  let result: Mesh;
  for (;;) { const step = execution.next(); if (step.done) { result = step.value; break; } }
  expect(result.vertices).toEqual(mesh.vertices);
  // The existing two-edge path proves which vertex belongs to this edge.
  // An equally close unrelated vertex must not enter either face.
  expect(result.faces[0]!.vertices).toEqual(Math.abs(offset) < 1e-9 ? [0,2,1,4] : [0,2,1]);
  expect(result.faces.slice(1)).toEqual(mesh.faces.slice(1));
});

test.each([[4e-10, true], [-4e-10, true], [4e-7, true], [4e-10, false]] as const)("conforms both subdivided sides of a seam with roundoff %s (solid %s)", (offset, closed) => {
  const mesh: Mesh = {
    dimension: 3, closed,
    vertices: [[0,0,0], [1,0,0], [0,1,0], [0,0,1], [0.25,offset,0], [0.75,-offset,0], [0.5,0,0]],
    faces: [[0,2,1,5], [0,4,1,3], [0,3,2], [1,2,3]].map(vertices => ({ vertices })),
  };
  const execution = conformMesh(mesh, new GeometryBudget({}));
  let result: Mesh;
  for (;;) { const step = execution.next(); if (step.done) { result = step.value; break; } }
  expect(result.vertices).toEqual(mesh.vertices);
  // Only vertices already on this boundary loop can enter the opposite face.
  expect(result.faces.map(face => face.vertices)).toEqual(closed && Math.abs(offset) < 1e-9
    ? [[0,2,1,5,4], [0,4,5,1,3], [0,3,2], [1,2,3]]
    : mesh.faces.map(face => face.vertices));
});

test("keeps cancelling faces balanced when a shared seam is subdivided", () => {
  const mesh: Mesh = {
    dimension: 3, closed: true,
    vertices: [[0,0,0], [1,0,0], [0,1,0], [0,0,1], [0.25,4e-10,0], [0.75,-4e-10,0]],
    faces: [[0,2,1,5], [0,4,1,3], [0,3,2], [1,2,3], [0,2,1,5], [5,1,2,0]].map(vertices => ({ vertices })),
  };
  const execution = conformMesh(mesh, new GeometryBudget({}));
  for (;;) {
    const step = execution.next();
    if (!step.done) continue;
    expect(step.value.faces.map(face => face.vertices)).toEqual([
      [0,2,1,5,4], [0,4,5,1,3], [0,3,2], [1,2,3], [0,2,1,5,4], [5,1,2,0,4]
    ]);
    break;
  }
});

test.each([true, false])("conforms seam loops meeting at a vertex (solid %s)", closed => {
  const mesh: Mesh = {
    dimension: 3, closed,
    vertices: [[0,0,0], [1,0,0], [0,1,0], [0,0,1], [0.25,4e-10,0], [0.75,-4e-10,0],
      [-1,0,0], [0,-1,0], [0,0,-1], [-0.25,4e-10,0], [-0.75,-4e-10,0]],
    faces: [[0,2,1,5], [0,4,1,3], [0,3,2], [1,2,3],
      [0,7,6,10], [0,9,6,8], [0,8,7], [6,7,8]].map(vertices => ({ vertices })),
  };
  const execution = conformMesh(mesh, new GeometryBudget({ maxOperations: 2000 }));
  let result: Mesh;
  for (;;) { const step = execution.next(); if (step.done) { result = step.value; break; } }
  expect(result.vertices).toEqual(mesh.vertices);
  expect(result.faces.map(face => face.vertices)).toEqual(closed
    ? [[0,2,1,5,4], [0,4,5,1,3], [0,3,2], [1,2,3],
      [0,7,6,10,9], [0,9,10,6,8], [0,8,7], [6,7,8]]
    : mesh.faces.map(face => face.vertices));
});

test("selects the longest seam direction when endpoints share an axis coordinate", () => {
  const mesh: Mesh = {
    dimension: 3,
    vertices: [[0,0,0], [1e-6,0,0], [0,200,0], [0,0,200], [0,0,1e-7]],
    faces: [[0,2,1], [0,4,1,3], [0,3,2], [1,2,3]].map(vertices => ({ vertices })),
  };
  const execution = conformMesh(mesh, new GeometryBudget({}));
  for (;;) {
    const step = execution.next();
    if (!step.done) continue;
    expect(step.value.faces[1]!.vertices).toEqual([0,4,0,1,3]);
    break;
  }
});

test("welds repeated facet vertices within a bounded work budget", () => {
  const mesh: Mesh = { dimension: 3, vertices: [], faces: [] };
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const start = mesh.vertices.length;
    mesh.vertices.push([x,y,0], [x+1,y,0], [x+1,y+1,0], [x,y,0], [x+1,y+1,0], [x,y+1,0]);
    mesh.faces.push({ vertices: [start,start+1,start+2] }, { vertices: [start+3,start+4,start+5] });
  }
  const execution = weldMesh(mesh, new GeometryBudget({ maxOperations: 20_000 }));
  for (;;) {
    const step = execution.next();
    if (!step.done) continue;
    expect(step.value.vertices).toHaveLength(17*17);
    expect(step.value.faces).toHaveLength(16*16*2);
    break;
  }
});

test("welds nearby points across spatial bucket boundaries in every direction", () => {
  // Bounds set the welding tolerance to one; each pair straddles a bucket
  // boundary while unrelated points remain outside the tolerance sphere.
  for (const sign of [-1,1]) for (const offset of [0,1]) {
    const mesh: Mesh = { dimension: 3, vertices: [[-1e12,0,0],[0,0,0]], faces: [] };
    for (let i = 0; i < 8; i++) {
      const point: [number,number,number] = [-1000 + i*10 + offset, -1000, -1000];
      mesh.vertices.push(point, point.map((v, axis) => v + ((i >> axis) & 1 ? sign : -sign)*0.2) as [number,number,number]);
    }
    const execution = weldMesh(mesh, new GeometryBudget({}));
    for (;;) {
      const step = execution.next();
      if (!step.done) continue;
      expect(step.value.vertices).toHaveLength(10);
      break;
    }
  }
});

test("conforms long strip edges using nearby vertices within a bounded work budget", () => {
  const mesh: Mesh = { dimension: 3, vertices: [], faces: [] };
  for (let y = 0; y <= 32; y++) for (let x = 0; x <= 32; x++) mesh.vertices.push([x,y,0]);
  for (let y = 0; y < 32; y += 2) mesh.faces.push({ vertices: [y*33,y*33+32,(y+1)*33+32,(y+1)*33] });
  const execution = conformMesh(mesh, new GeometryBudget({ maxOperations: 85_000 }));
  let result: Mesh;
  for (;;) { const step = execution.next(); if (step.done) { result = step.value; break; } }
  expect(result.faces).toHaveLength(16);
  for (const face of result.faces) expect(face.vertices).toHaveLength(66);
});

test.each([1, -1])("conforms separated diagonal solids without scanning unrelated vertices (direction %s)", sign => {
  const mesh: Mesh = { dimension: 3, vertices: [], faces: [] };
  for (let i = 0; i < 500; i++) {
    const offset = i / 10, base = mesh.vertices.length;
    mesh.vertices.push([offset, 0, 0], [offset + 100, 100, 100 * sign], [offset + 100, 100.01, 100 * sign], [offset + 100, 100, 100.01 * sign], [offset + 50, 50, 50 * sign]);
    for (const face of [[0, 2, 1], [0, 4, 1, 3], [0, 3, 2], [1, 2, 3]]) mesh.faces.push({ vertices: face.map(index => base + index) });
  }
  const execution = conformMesh(mesh, new GeometryBudget({ maxOperations: 300_000 }));
  let result: Mesh;
  for (;;) { const step = execution.next(); if (step.done) { result = step.value; break; } }
  expect(result.vertices).toEqual(mesh.vertices);
  for (let i = 0; i < 500; i++) {
    expect(result.faces[i * 4]!.vertices).toEqual([i * 5, i * 5 + 2, i * 5 + 1, i * 5 + 4]);
    expect(result.faces.slice(i * 4 + 1, i * 4 + 4)).toEqual(mesh.faces.slice(i * 4 + 1, i * 4 + 4));
  }
});

test.each([[0,1,2,3,4,3,2], [3,4,3,2,0,1,2]])("triangulates a face with a retraced boundary spur %j", (...indices) => {
  const mesh: Mesh = { dimension: 3, vertices: [[0,0,0],[4,0,0],[0,4,0],[0,5,0],[0,6,0]], faces: [] };
  const generator = triangulateFace(mesh, { vertices: indices }, new GeometryBudget({}));
  let triangles: Face[];
  for (;;) { const step = generator.next(); if (step.done) { triangles = step.value; break; } }
  expect(triangles).toHaveLength(1);
  expect(new Set(triangles[0]!.vertices)).toEqual(new Set([0,1,2]));
});

const cases: { vertices: Mesh["vertices"] }[] = [{ vertices: [[18.75, -22.5, -10], [18.75, -22.5, -10.000639645599243], [18.063981528124142, -22.5, -10.00101595492718], [16.783760072045986, -22.5, -10.001614008088278], [16.783760068626233, -22.5, -10.00161400808963], [15.43161623833102, -22.5, -10.002149422875986], [15, -22.5, -10.0022930844209], [15, -22.5, -10]] }, { vertices: [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1e-9]] }, { vertices: [
    [0.38166562882444066,9.945218953682733,-1.0452846326765346],
    [1.0452846326765346,9.945218953682733,-1.0452846326765346],
    [1.252762253343517,9.901118224010283,-1.252762253343517],
    [1.6358037153943303,9.759612291606459,-1.9184953236003666],
    [1.413425055184231,9.759612291606459,-1.9184953236003666],
    [1.2879157259738871,9.782190585595353,-1.8122728018795589],
    [0.6274885223131856,9.900997049276825,-1.2533323356430488],
    [0.6229690855058845,9.901810065915042,-1.2495073930873857]
  ] }, { vertices: [
    [9.573172319904476,-10.942149241266941,2], [9.573172319904476,-13.015572578425605,2],
    [11.07960255290906,-13.015572578425605,2], [11.049491764197573,-12.974128633231988,2],
    [11.020625041641493,-12.934396998202544,2], [10.731957816080705,-12.5370806479081,2],
    [10.717245852043476,-12.516831366592637,2], [10.570126211671187,-12.314338553437999,2],
    [10.516691188735509,-12.240791553949368,2], [9.982340959378714,-11.505321559063052,2],
    [9.977388470904874,-11.498505043466315,2], [9.927863586166476,-11.430339887498981,2]
  ] }, { vertices: [
    [9.367260228796688,1.5213598542106312,5],
    [9.98608970198006,1.621865476357144,5],
    [11.430025139407924,1.8563785946990066,5],
    [12.617956922419284,2.049313527653944,5],
    [15.389797749445787,2.49949503788213,5],
    [15.428765493074929,2.5058238853058725,5],
    [15.519690228209594,2.520591195961273,5],
    [16.120433677591198,2.618159422341868,5],
    [16.1204336775912,3.8701737131494065,5],
    [15.142916522053344,3.635492607468353,5],
    [14.896859016631417,3.576419426904308,5],
    [14.322724837313586,3.4385820055882026,5],
    [13.871164856634262,3.3301720457764694,5],
    [12.817524901715839,3.0772154728824246,5],
    [12.493642645171503,2.999458222643193,5],
    [11.73791737990139,2.8180246387516528,5],
    [11.707125548330142,2.8106321740382234,5],
    [11.63527794133056,2.793383089706888,5],
    [10.915948832064771,2.620687449784152,5],
    [9.275325411712549,2.226808614908002,5]
  ] }];

// Reduced shared-boundary faces from the downloaded model render failures.
cases.push({ vertices: [[0,-14.984818039515794,22.389678202159136],[0,-15.002739547353697,22.407599709997037],[0,-15.0214003884803,22.407599709997037],[0,-15.005887450304582,22.400000000000002],[0,-14.99464726949124,22.39449349223841],[0,-14.994609926697839,22.394475198192687],[0,-14.988926348180252,22.391690841807282]] });
cases.push({ vertices: [[-2.02499999961828,3.5074028853269756,11],[-4.525001526969106,3.507402885326976,11],[-7.024998473030894,3.5074028853269765,11],[-7.799999999999999,2.1650608646730243,11],[-9.049998473030893,-1.7763568394002505e-15,11],[-7.799999999999999,-2.1650608646730243,11],[-7.024998473030893,-3.507402885326976,11],[-6.07500000038172,-3.507402885326976,11],[-4.049999999999999,8.881784197001252e-16,11],[-4.049997709546343,3.967182105490963e-06,11],[-2.8000015269691048,2.1650608646730243,11]] });

for (const reversal of [1e-10, 1e-11]) cases.push({ vertices: [[0,0,0],[2,0,0],[2,2,0],[0,2,0],[0,1,0],[0,1+reversal,0],[0,0.5,0]] });
cases.push({ vertices: [[-113.8610551634142,175,2.220376494572759],[-113.78259286834962,176.5971367069695,2.220376494572759],[-114.03310243721555,176.19314756962459,2.47487373650074],[-114.0917180186213,175,2.47487373650074],[-114.09171801783617,175,2.474873735634482],[-114.09171801645242,175,2.474873734107747],[-114.09171801603087,175,2.4748737341529163],[-114.09171801160045,175,2.474873728754425]] });

test.each(cases)("triangulates faces with nearly collinear shared boundary points", ({ vertices }) => {
  const mesh: Mesh = { dimension: 3, faces: [], vertices };
  const face = { vertices: mesh.vertices.map((_,i) => i) };
  const generator = triangulateFace(mesh, face, new GeometryBudget({}));
  let triangles: Face[];
  for (;;) { const step = generator.next(); if (step.done) { triangles = step.value; break; } }
  expect(triangles).toHaveLength(vertices.length - 2);
  const edges = new Map<string, number>();
  for (const triangle of [...triangles, { vertices: [...face.vertices].reverse() }]) for (let i=0;i<triangle.vertices.length;i++) {
    const a=triangle.vertices[i]!, b=triangle.vertices[(i+1)%triangle.vertices.length]!, key=`${Math.min(a,b)},${Math.max(a,b)}`;
    edges.set(key,(edges.get(key)??0)+(a<b?1:-1));
  }
  expect([...edges.values()].every(count => count === 0)).toBe(true);
});

test("rejects a self-intersecting face instead of fanning across its boundary", () => {
  const mesh: Mesh = { dimension: 3, vertices: [[0,0,0],[3,0,0],[3,3,0],[0,3,0],[1,1,0],[2,1,0]], faces: [] };
  expect(() => {
    for (const step of triangulateFace(mesh, { vertices: [0,1,3,5,4,2] }, new GeometryBudget({}))) void step;
  }).toThrow("self-intersecting");
});

test("triangulates long collinear tails without repeatedly checking proven convexity", () => {
  const mesh: Mesh = { dimension: 3, vertices: [[0,0,0],[1,0,0],[0,1,0]], faces: [] };
  for (let i = 1; i < 250; i++) mesh.vertices.push([0, 1 - i / 250, 0]);
  const execution = triangulateFace(mesh, { vertices: mesh.vertices.map((_, i) => i) }, new GeometryBudget({ maxOperations: 70_000 }));
  for (;;) {
    const result = execution.next();
    if (!result.done) continue;
    expect(result.value).toHaveLength(mesh.vertices.length - 2);
    break;
  }
});

test.each(["circle", "subdivided triangle"])("triangulates a dense convex %s within a linear work budget", shape => {
  const mesh: Mesh = { dimension: 3, vertices: [], faces: [] };
  if (shape === "circle") for (let i = 0; i < 1000; i++) mesh.vertices.push([Math.cos(i * Math.PI / 500), Math.sin(i * Math.PI / 500), 0]);
  else { mesh.vertices.push([0, 0, 0], [1, 0, 0]); for (let i = 0; i < 1000; i++) mesh.vertices.push([0, 1 - i / 1000, 0]); }
  const indices = mesh.vertices.map((_, i) => i), execution = triangulateFace(mesh, { vertices: indices }, new GeometryBudget({ maxOperations: 15_000 }));
  let result: Face[];
  for (;;) { const step = execution.next(); if (step.done) { result = step.value; break; } }
  expect(result).toHaveLength(indices.length - 2);
  const balances = new Map<string, number>();
  let area = 0;
  for (const face of [...result, { vertices: [...indices].reverse() }]) for (let i = 0; i < face.vertices.length; i++) {
    const a = face.vertices[i]!, b = face.vertices[(i + 1) % face.vertices.length]!, key = `${Math.min(a, b)},${Math.max(a, b)}`;
    balances.set(key, (balances.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  for (const face of result) {
    const a = mesh.vertices[face.vertices[0]!]!, b = mesh.vertices[face.vertices[1]!]!, c = mesh.vertices[face.vertices[2]!]!;
    area += ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  }
  expect([...balances.values()].every(value => value === 0)).toBe(true);
  expect(area).toBeCloseTo(shape === "circle" ? Math.sin(Math.PI / 500) * 500 : 0.5, 10);
});

test("does not mistake a multiply wound star for a convex face", () => {
  const mesh: Mesh = { dimension: 3, vertices: [], faces: [] };
  for (let i = 0; i < 5; i++) mesh.vertices.push([Math.cos(i * Math.PI * 4 / 5), Math.sin(i * Math.PI * 4 / 5), 0]);
  expect(() => { for (const step of triangulateFace(mesh, { vertices: [0, 1, 2, 3, 4] }, new GeometryBudget({}))) void step; }).toThrow("self-intersecting");
});

test.each([false, true])("triangulates a concave corner with consecutive near-coincident vertices (reverse %s)", reverse => {
  const mesh: Mesh = { dimension: 3, vertices: [[0,0,0], [3,0,0], [3,1,0], [1,1,0], [1,1 + 1e-15,0], [1,3,0], [0,3,0]], faces: [] };
  const boundary = mesh.vertices.map((_, index) => index);
  if (reverse) boundary.reverse();
  const execution = triangulateFace(mesh, { vertices: boundary }, new GeometryBudget({}));
  let triangles: Face[];
  for (;;) { const step = execution.next(); if (step.done) { triangles = step.value; break; } }
  let area = 0;
  const edges = new Map<string, number>();
  for (const face of triangles) {
    const [a, b, c] = face.vertices.map(index => mesh.vertices[index]!);
    const signed = ((b![0] - a![0]) * (c![1] - a![1]) - (b![1] - a![1]) * (c![0] - a![0])) / 2;
    expect(signed * (reverse ? -1 : 1)).toBeGreaterThanOrEqual(-1e-14);
    area += signed;
    for (let i = 0; i < 3; i++) {
      const a = face.vertices[i]!, b = face.vertices[(i + 1) % 3]!, key = [Math.min(a,b), Math.max(a,b)].join(",");
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  expect(area).toBeCloseTo(reverse ? -5 : 5, 12);
  for (let i = 0; i < boundary.length; i++) {
    const a = boundary[i]!, b = boundary[(i + 1) % boundary.length]!, key = [Math.min(a,b), Math.max(a,b)].join(",");
    expect(edges.get(key)).toBe(a < b ? 1 : -1);
    edges.delete(key);
  }
  expect([...edges.values()].every(balance => balance === 0)).toBe(true);
});

test.each([false, true])("retains a thin loop joined to a retraced boundary at one vertex (reverse %s)", reverse => {
  const mesh: Mesh = { dimension: 3, vertices: [[0,0,0], [1,1,0], [2,2,0], [2+1e-9,2,0], [.5,.5,0]], faces: [] };
  const face: Face = { vertices: [0,1,2,3,1,4] };
  if (reverse) face.vertices.reverse();
  faceTolerance.set(face, 1.2e-10);
  const execution = triangulateFace(mesh, face, new GeometryBudget({}));
  let triangles: Face[];
  for (;;) { const step = execution.next(); if (step.done) { triangles = step.value; break; } }
  let area = 0;
  const balance = new Map<string, number>();
  for (const triangle of triangles) {
    const [a,b,c] = triangle.vertices.map(i => mesh.vertices[i]!);
    area += ((b![0]-a![0])*(c![1]-a![1])-(b![1]-a![1])*(c![0]-a![0]))/2;
  }
  for (const [faces, sign] of [[triangles, 1], [[face], -1]] as const) for (const polygon of faces) for (let i = 0; i < polygon.vertices.length; i++) {
    const a=polygon.vertices[i]!, b=polygon.vertices[(i+1)%polygon.vertices.length]!, key=[Math.min(a,b),Math.max(a,b)].join(",");
    balance.set(key,(balance.get(key)??0)+sign*(a<b?1:-1));
  }
  expect(Math.abs(area-(reverse?5e-10:-5e-10))).toBeLessThan(1e-15);
  expect([...balance.values()].every(value=>value===0)).toBe(true);
});

test.each([false, true])("keeps a hole joined by a repeated bridge vertex (reverse %s)", reverse => {
  const vertices: Mesh["vertices"] = [[0,0,0],[4,0,0],[4,4,0],[0,4,0],[1,1,0],[1,3,0],[3,3,0],[3,1,0]];
  const face: Face = { vertices: [0,1,2,3,0,4,5,6,7,4] };
  if (reverse) face.vertices.reverse();
  const execution = triangulateFace({ dimension: 3, vertices, faces: [] }, face, new GeometryBudget({}));
  let triangles: Face[];
  for (;;) { const step = execution.next(); if (step.done) { triangles = step.value; break; } }
  let area = 0;
  for (const triangle of triangles) {
    const [a,b,c] = triangle.vertices.map(i=>vertices[i]!);
    const signed=((b![0]-a![0])*(c![1]-a![1])-(b![1]-a![1])*(c![0]-a![0]))/2;
    expect(signed*(reverse?-1:1)).toBeGreaterThanOrEqual(0);
    area+=Math.abs(signed);
  }
  expect(area).toBe(12);
});

test.each([0, 1e-15, -1e-15].flatMap(offset => [false, true].flatMap(reverse => [0, 1, 2, 3].map(start => ({ offset, reverse, start })))))
("avoids a degenerate diagonal through a quad's subdivided edge ($offset, reverse=$reverse, start=$start)", ({ offset, reverse, start }) => {
  const indices = [0,1,2,3].map((_, i) => (start + i) % 4);
  if (reverse) indices.reverse();
  const face: Face = { vertices: indices, color: [1,0.5,0,1], cut: true };
  const mesh: Mesh = { dimension: 3, vertices: [[0,0,0], [1,offset,0], [2,0,0], [0,1,0]], faces: [face] };
  const execution = triangulateFace(mesh, face, new GeometryBudget({}));
  let triangles: Face[];
  for (;;) { const step = execution.next(); if (step.done) { triangles = step.value; break; } }
  expect(triangles).toHaveLength(2);
  const edges = new Map<string, number>();
  let totalArea = 0;
  for (const triangle of triangles) {
    expect(triangle.color).toEqual(face.color); expect(triangle.cut).toBe(true);
    const [a,b,c] = triangle.vertices.map(index => mesh.vertices[index]!) as [Vec3, Vec3, Vec3];
    const area = ((b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0])) / 2;
    expect((reverse ? -1 : 1) * area).toBeGreaterThan(0.49); totalArea += area;
    for (let i = 0; i < 3; i++) {
      const a = triangle.vertices[i]!, b = triangle.vertices[(i + 1) % 3]!;
      const key = `${Math.min(a,b)},${Math.max(a,b)}`;
      edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  }
  for (let i = 0; i < 4; i++) {
    const a = indices[i]!, b = indices[(i + 1) % 4]!, key = `${Math.min(a,b)},${Math.max(a,b)}`;
    edges.set(key, (edges.get(key) ?? 0) - (a < b ? 1 : -1));
  }
  expect([...edges.values()].every(balance => balance === 0)).toBe(true);
  expect(totalArea).toBeCloseTo(reverse ? -1 : 1, 12);
});
