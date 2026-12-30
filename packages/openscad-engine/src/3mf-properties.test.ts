import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { meshBounds, meshVolume } from "./mesh.js";
import { writeZip } from "./zip.js";
import { GeometryBudget } from "./geometry-budget.js";
import propertyFixtures from "./3mf-properties.native.json" with { type: "json" };

test.each(propertyFixtures.cases)("imports native uniform 3MF properties: $name", async fixture => {
  const bytes = Uint8Array.from(atob(fixture.archive), c => c.charCodeAt(0));
  const scene = (await evaluateScad('import("model.3mf");')).scene;
  const model = await buildGeometry(scene, { readFile: async () => bytes });
  if (model?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshBounds(model)).toEqual(fixture.bounds);
  expect(meshVolume(model)).toBeCloseTo(fixture.volume, 8);
  expect(model.faces).toHaveLength(12);
  for (const face of model.faces) expect(face.color).toEqual(fixture.color);
});

test.each([
  { properties: 'p1="1" p2="01" p3="001"', color: [0, 1, 0, 1] },
  { properties: 'pid="6" p2="0"', color: [0, 0, 1, 1] },
  { properties: 'p2="1"', color: undefined },
  { properties: 'p1="0" p3="1"', color: undefined }
])("preserves 3MF material selection and rejects gradients: $properties", async ({ properties, color }) => {
  const encoder = new TextEncoder(), files = new Map([
    ["_rels/.rels", encoder.encode('<Relationships><Relationship Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" Target="/3D/part.model"/></Relationships>')],
    ["3D/part.model", encoder.encode(`<model><resources>
      <basematerials id="5"><base displaycolor="#FF0000"/><base displaycolor="#00FF00"/></basematerials>
      <basematerials id="6"><base displaycolor="#0000FF"/></basematerials>
      <object id="1" pid="5" pindex="0"><mesh><vertices>
        <vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/>
      </vertices><triangles><triangle v1="0" v2="1" v3="2" ${properties}/></triangles></mesh></object>
      </resources><build><item objectid="1"/></build></model>`)]
  ]);
  const archive = writeZip(files, 10000, new GeometryBudget({})); let bytes: Uint8Array;
  for (;;) { const step = archive.next(); if (step.done) { bytes = step.value; break; } }
  const scene = (await evaluateScad('import("model.3mf");')).scene;
  const model = buildGeometry(scene, { readFile: async () => bytes });
  if (!color) await expect(model).rejects.toThrow("3MF per-vertex color interpolation is not implemented");
  else {
    const mesh = await model;
    if (mesh?.dimension !== 3) throw new Error("Expected a solid");
    expect(mesh.faces.map(face => face.color)).toEqual([color]);
  }
});

