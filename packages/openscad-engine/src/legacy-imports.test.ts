import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, exportCsg, meshBounds, meshVolume } from "./index.js";

const off = new TextEncoder().encode("OFF\n4 4 0\n0 0 0\n2 0 0\n0 3 0\n0 0 4\n3 0 2 1\n3 0 1 3\n3 1 2 3\n3 2 0 3\n");
const stl = new TextEncoder().encode("solid tetra\n" + [
  [[0,0,0],[0,3,0],[2,0,0]], [[0,0,0],[2,0,0],[0,0,4]],
  [[2,0,0],[0,3,0],[0,0,4]], [[0,3,0],[0,0,0],[0,0,4]]
].map(points => "facet normal 0 0 0\nouter loop\n" + points.map(p => "vertex " + p.join(" ")).join("\n") + "\nendloop\nendfacet\n").join("") + "endsolid tetra\n");
const dxf = new TextEncoder().encode([0,"SECTION",2,"ENTITIES",0,"LWPOLYLINE",8,"selected",90,4,70,1,10,0,20,0,10,4,20,0,10,4,20,2,10,0,20,2,0,"ENDSEC",0,"EOF"].join("\n") + "\n");

// OpenSCAD 2021.01 OFF records: tetrahedron volume 4, bounds [0,0,0]–[2,3,4].
test.each(["import_off", "import_stl"])("%s forces its parser independently of the filename", async operation => {
  const bytes = operation === "import_off" ? off : stl;
  for (const file of ["tetra.data", operation === "import_off" ? "tetra.stl" : "tetra.off"]) {
    const evaluated = await evaluateScad(`${operation}(filename="${file}",layername="selected",origin=[1,2],scale=3);`, { filename: "/models/main.scad" });
    expect(evaluated.diagnostics).toEqual([]);
    const files: string[] = [];
    const mesh = await buildGeometry(evaluated.scene, { readFile: async file => { files.push(file); return bytes; } });
    expect(files).toEqual([`/models/${file}`]);
    if (mesh?.dimension !== 3) throw new Error("Expected imported mesh");
    expect(meshVolume(mesh)).toBeCloseTo(4, 8);
    expect(meshBounds(mesh)).toEqual({ min: [0,0,0], max: [2,3,4] });
    const source = await exportCsg(evaluated.scene, { filename: "/export/scene.csg" });
    expect(source).toContain(`file = "../models/${file}"`);
    const roundtrip = await evaluateScad(source, { filename: "/export/scene.csg" });
    expect(await buildGeometry(roundtrip.scene, { readFile: async () => bytes })).toEqual(mesh);
  }
});

test("import_dxf retains layer, origin and scale at their native argument positions", async () => {
  const evaluated = await evaluateScad('linear_extrude(2)import_dxf("drawing.data","selected",7,[1,2],3);');
  expect(evaluated.diagnostics).toEqual([]);
  const mesh = await buildGeometry(evaluated.scene, { readFile: async () => dxf });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded DXF");
  // Recorded OpenSCAD 2021.01, independent of filename extension.
  expect(meshVolume(mesh)).toBeCloseTo(144, 8);
  expect(meshBounds(mesh)).toEqual({ min: [-3,-6,0], max: [9,0,2] });
});

test("legacy imports retain asset limits and allow user module overrides", async () => {
  const evaluated = await evaluateScad('import_off("shape.data");');
  await expect(buildGeometry(evaluated.scene, { readFile: async () => off, maxAssetBytes: off.length - 1 })).rejects.toThrow("asset byte limit");
  await expect(buildGeometry(evaluated.scene, { readFile: async () => off, maxAssetFiles: 0 })).rejects.toThrow("asset file limit");
  const overridden = await evaluateScad('module import_off(file) { cube(2); } import_off("unread.data");');
  const mesh = await buildGeometry(overridden.scene);
  if (mesh?.dimension !== 3) throw new Error("Expected user module");
  expect(meshVolume(mesh)).toBeCloseTo(8, 8);
});
