import { expect, test, vi } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import { GeometryBudget } from "./geometry-budget.js";
import { writeZip } from "./zip.js";
import native from "./3mf-parts.native.json" with { type: "json" };

const production = "http://schemas.microsoft.com/3dmanufacturing/production/2015/06";
const relationship = "http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel";
const tetrahedron = '<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="2" y="0" z="0"/><vertex x="0" y="3" z="0"/><vertex x="0" y="0" z="4"/></vertices><triangles><triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="1" v3="3"/><triangle v1="0" v2="3" v3="2"/><triangle v1="1" v2="2" v3="3"/></triangles></mesh>';

function archive(parts: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const files = new Map(Object.entries({
    "_rels/.rels": `<Relationships><Relationship Type="${relationship}" Target="/3D/main.model"/></Relationships>`,
    ...parts
  }).map(([path, xml]) => [path, encoder.encode(xml)]));
  const execution = writeZip(files, 1_000_000, new GeometryBudget({}));
  for (;;) { const step = execution.next(); if (step.done) return step.value; }
}

test.each(native.cases)("imports a 3MF reference to another model part: $name", async fixture => {
  const bytes = Uint8Array.from(atob(fixture.archive), c => c.charCodeAt(0));
  const scene = (await evaluateScad('import("model.3mf");')).scene;
  const mesh = await buildGeometry(scene, { readFile: async () => bytes });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshBounds(mesh)).toEqual(fixture.bounds);
  expect(meshVolume(mesh)).toBeCloseTo(fixture.volume, 10);
  expect(mesh.faces.every(face => face.color?.join() === "1,0,0,1")).toBe(true);
});

test.each(["model", "components", "component"])("scopes object IDs, materials and namespace declarations to their parts (%s)", async declaration => {
  const namespace = `xmlns:q="${production}"`;
  const bytes = archive({
    "3D/main.model": `<model ${declaration === "model" ? namespace : ""}><resources><object id="1"><components ${declaration === "components" ? namespace : ""}>
      <component objectid="1" q:path="/3D/red.model" ${declaration === "component" ? namespace : ""}/>
      <component objectid="1" q:path="/3D/blue.model" transform="1 0 0 0 1 0 0 0 1 10 0 0" ${declaration === "component" ? namespace : ""}/>
      </components></object><basematerials id="2"><base displaycolor="#00ff00"/></basematerials></resources><build><item objectid="1"/></build></model>`,
    "3D/_rels/main.model.rels": `<Relationships><Relationship Type="${relationship}" Target="red.model"/><Relationship Type="${relationship}" Target="/3D/blue.model"/></Relationships>`,
    "3D/red.model": `<model><resources><object id="1" pid="2" pindex="0">${tetrahedron}</object><basematerials id="2"><base displaycolor="#ff0000"/></basematerials></resources></model>`,
    "3D/blue.model": `<model><resources><object id="1" pid="2" pindex="0">${tetrahedron}</object><basematerials id="2"><base displaycolor="#0000ff"/></basematerials></resources></model>`
  });
  const readFile = vi.fn(async () => bytes);
  const mesh = await buildGeometry((await evaluateScad('import("model.3mf");')).scene, { readFile });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(readFile).toHaveBeenCalledTimes(1);
  expect(meshVolume(mesh)).toBeCloseTo(8, 10);
  expect(meshBounds(mesh)).toEqual({ min: [0,0,0], max: [12,3,4] });
  for (const face of mesh.faces) {
    const x = mesh.vertices[face.vertices[0]!]![0];
    expect(face.color).toEqual(x < 10 ? [1,0,0,1] : [0,0,1,1]);
  }
});

test("a shadowed namespace does not redirect a local object to another part", async () => {
  const bytes = archive({
    "3D/main.model": `<model xmlns:p="${production}"><resources><object id="1"><components><component xmlns:p="urn:unrelated" p:path="/missing.model" objectid="2"/></components></object><object id="2">${tetrahedron}</object></resources><build><item objectid="1"/></build></model>`
  });
  const mesh = await buildGeometry((await evaluateScad('import("model.3mf");')).scene, { readFile: async () => bytes });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshVolume(mesh)).toBeCloseTo(4, 10);
});

test.each([
  { path: "/3D/part.model", target: "", message: "no internal relationship" },
  { path: "/3D/part.model", target: "/3D/part.model", message: "model part is missing" },
  { path: "/../outside.model", target: "", message: "invalid 3MF model path" },
  { path: "/%2e%2e/outside.model", target: "", message: "invalid 3MF model path" },
  { path: "https://example.com/part.model", target: "", message: "invalid 3MF model path" }
])("rejects unresolved archive references without reading another file ($path, $target)", async ({ path, target, message }) => {
  const bytes = archive({
    "3D/main.model": `<model xmlns:p="${production}"><resources/><build><item objectid="1" p:path="${path}"/></build></model>`,
    "3D/_rels/main.model.rels": `<Relationships>${target ? `<Relationship Type="${relationship}" Target="${target}"/>` : ""}</Relationships>`
  });
  const readFile = vi.fn(async () => bytes);
  await expect(buildGeometry((await evaluateScad('import("model.3mf");')).scene, { readFile })).rejects.toThrow(message);
  expect(readFile).toHaveBeenCalledTimes(1);
});

test("detects component cycles across model parts", async () => {
  const bytes = archive({
    "3D/main.model": `<model xmlns:p="${production}"><resources><object id="1"><components><component objectid="1" p:path="/3D/part.model"/></components></object></resources><build><item objectid="1"/></build></model>`,
    "3D/part.model": `<model xmlns:p="${production}"><resources><object id="1"><components><component objectid="1" p:path="/3D/main.model"/></components></object></resources></model>`,
    "3D/_rels/main.model.rels": `<Relationships><Relationship Type="${relationship}" Target="/3D/part.model"/></Relationships>`,
    "3D/_rels/part.model.rels": `<Relationships><Relationship Type="${relationship}" Target="/3D/main.model"/></Relationships>`
  });
  await expect(buildGeometry((await evaluateScad('import("model.3mf");')).scene, { readFile: async () => bytes })).rejects.toThrow("recursive 3MF component reference");
});

test("bounds component depth across model parts", async () => {
  const parts: Record<string, string> = {};
  for (let i = 0; i < 130; i++) {
    const name = i === 0 ? "main" : String(i);
    parts[`3D/${name}.model`] = `<model xmlns:p="${production}"><resources><object id="1"><components><component objectid="1" p:path="/3D/${i + 1}.model"/></components></object></resources><build><item objectid="1"/></build></model>`;
    parts[`3D/_rels/${name}.model.rels`] = `<Relationships><Relationship Type="${relationship}" Target="/3D/${i + 1}.model"/></Relationships>`;
  }
  const bytes = archive(parts);
  await expect(buildGeometry((await evaluateScad('import("model.3mf");')).scene, { readFile: async () => bytes })).rejects.toThrow("component depth limit");
});

test.each([{ maxVertices: 1 }, { maxFaces: 1 }])("charges referenced meshes to the shared geometry budget (%j)", async limits => {
  const bytes = Uint8Array.from(atob(native.cases[0]!.archive), c => c.charCodeAt(0));
  await expect(buildGeometry((await evaluateScad('import("model.3mf");')).scene, { readFile: async () => bytes, ...limits })).rejects.toThrow("limit exceeded");
});
