import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, exportCsg, meshVolume } from "./index.js";
import references from "./csg-assets.native.json" with { type: "json" };

test.each(references.cases)("preserves declaration-relative CSG assets: $name", async reference => {
  const files = new Map(Object.entries(reference.files).map(([path, source]) => [path, new TextEncoder().encode(source!)]));
  const before = structuredClone(files), reads: string[] = [];
  const readFile = async (path: string): Promise<Uint8Array> => {
    reads.push(path);
    const bytes = files.get(path);
    if (!bytes) throw Object.assign(new Error(path), { code: "ENOENT" });
    return bytes;
  };
  const original = await evaluateScad(reference.files["models/main.scad"], { filename: "models/main.scad", readFile });
  const sceneBefore = structuredClone(original.scene);
  reads.length = 0;
  const csg = await exportCsg(original.scene, { filename: "models/main.scad" });
  expect(reads).toEqual([]);
  expect(csg).toContain(`file = ${JSON.stringify(reference.exportedAsset)}`);
  const geometry = await buildGeometry(original.scene, { readFile });
  expect(reads).toEqual([reference.asset]);
  expect(geometry?.dimension).toBe(3);
  if (geometry?.dimension !== 3) throw new Error("Expected original solid");
  expect(meshVolume(geometry)).toBeCloseTo(reference.name.startsWith("import") ? 1 : 8);
  for (const source of [csg, reference.nativeCsg]) {
    reads.length = 0;
    const roundtrip = await evaluateScad(source, { filename: "models/model.csg" });
    expect(await buildGeometry(roundtrip.scene, { readFile })).toEqual(geometry);
    expect(reads).toEqual([reference.asset]);
  }
  // Native relative paths remain relative to the original main directory,
  // even if the caller writes the CSG output elsewhere.
  const moved = await evaluateScad(csg, { filename: "exports/model.csg" });
  const missing = await buildGeometry(moved.scene, { readFile });
  expect(missing?.dimension === 3 ? missing.faces.length : 0).toBe(0);
  expect(original.scene).toEqual(sceneBefore);
  expect(files).toEqual(before);
});

test.each(["/models/main.scad", "models/./main.scad", "models/sub/../main.scad"])("normalizes source and declaration paths for %s", async filename => {
  const original = await evaluateScad('use <lib/part.scad> part();', {
    filename, readFile: async () => new TextEncoder().encode('module part(){import("../assets/./unit.off");}')
  });
  expect(await exportCsg(original.scene, { filename })).toContain('file = "assets/unit.off"');
});

test("keeps absolute and empty asset filenames and formats non-string surface names", async () => {
  const original = await evaluateScad('include <lib/part.scad>', {
    filename: "/models/main.scad",
    readFile: async () => new TextEncoder().encode('import("/assets/unit.off");surface("");surface(undef);surface(3);surface([1,2]);')
  });
  const csg = await exportCsg(original.scene, { filename: "/models/main.scad" });
  const roundtrip = await evaluateScad(csg);
  expect(roundtrip.scene.map(node => node.parameters.file)).toEqual(["/assets/unit.off", "", undefined, "lib/3", "lib/[1, 2]"]);
});

test("exports libraries outside the main directory and nested module calls", async () => {
  const files = new Map([
    ["/shared/outer.scad", 'use <nested/inner.scad> module outer(){translate([1,0,0])inner();}'],
    ["/shared/nested/inner.scad", 'module inner(){import("parts/my cube.off");}']
  ]);
  const { scene } = await evaluateScad('use <outer.scad> outer();', {
    filename: "/models/main.scad", libraryPaths: ["/shared"],
    readFile: async path => {
      const source = files.get(path);
      if (!source) throw Object.assign(new Error(path), { code: "ENOENT" });
      return new TextEncoder().encode(source);
    }
  });
  expect(await exportCsg(scene, { filename: "/models/main.scad" })).toContain('file = "../shared/nested/parts/my cube.off"');
});

test("uses the input directory for unnamed source exports", async () => {
  const { scene } = await evaluateScad('include <lib/part.scad>', {
    readFile: async () => new TextEncoder().encode('surface("heights.dat");')
  });
  expect(await exportCsg(scene)).toContain('file = "lib/heights.dat"');
});
