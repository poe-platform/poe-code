import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume } from "./index.js";
import type { Diagnostic } from "./ast.js";

const missing = Object.assign(new Error("missing asset"), { code: "ENOENT" });

test.each(['import("missing.stl");', 'surface("missing.dat");'])("recovers a missing asset in %s", async source => {
  const diagnostics: Diagnostic[] = [], paths: string[] = [];
  const scene = (await evaluateScad(source + "cube(2);", { filename: "/models/main.scad" })).scene;
  const options = {
    libraryPaths: ["/assets"],
    readFile: async (path: string) => { paths.push(path); throw missing; },
    onDiagnostic: (diagnostic: Diagnostic) => diagnostics.push(diagnostic)
  };
  const geometry = await buildGeometry(scene, options);
  if (geometry?.dimension !== 3) throw new Error("Expected the remaining cube");
  expect(meshVolume(geometry)).toBeCloseTo(8, 10);
  const filename = source.includes("surface") ? "missing.dat" : "missing.stl";
  expect(paths).toEqual([`/models/${filename}`]);
  expect(diagnostics).toEqual([{ severity: "warning", message: expect.stringContaining(filename), location: expect.objectContaining({ file: "/models/main.scad", line: 1 }) }]);
  const reason = new Error("stop on missing asset");
  await expect(buildGeometry(scene, { readFile: async () => { throw missing; }, onDiagnostic: () => { throw reason; } })).rejects.toBe(reason);
});

test.each(["stl", "svg", "dxf"])("retains missing %s dimensions in Boolean operations", async extension => {
  const primitive = extension === "stl" ? "cube(2);" : "square(2);";
  const empty = extension === "stl" ? { dimension: 3, vertices: [], faces: [] } : { dimension: 2, contours: [] };
  for (const source of [
    `intersection(){${primitive}import("missing.${extension}");}`,
    `difference(){import("missing.${extension}");${primitive}}`
  ]) {
    const scene = (await evaluateScad(source)).scene;
    expect(await buildGeometry(scene, { readFile: async () => { throw missing; } })).toEqual(empty);
  }
});

test("does not turn access failures or cancellation into missing-asset warnings", async () => {
  const scene = (await evaluateScad('import("secret.stl");cube();')).scene;
  const denied = Object.assign(new Error("access denied"), { code: "EACCES" });
  const diagnostics: Diagnostic[] = [];
  await expect(buildGeometry(scene, { readFile: async () => { throw denied; }, onDiagnostic: value => diagnostics.push(value) })).rejects.toBe(denied);
  const controller = new AbortController(), reason = Object.assign(new Error("cancelled"), { code: "ENOENT" });
  await expect(buildGeometry(scene, { signal: controller.signal, readFile: async () => { controller.abort(reason); throw reason; }, onDiagnostic: value => diagnostics.push(value) })).rejects.toBe(reason);
  expect(diagnostics).toEqual([]);
});
