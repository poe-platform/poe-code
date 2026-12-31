import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshVolume } from "./index.js";
import type { Diagnostic } from "./ast.js";

// Native OpenSCAD 2026.11-RC1 keeps the cube after these asset diagnostics.
test.each(["", "undef", '""', "3", "true", "[1,2]", '"unknown.xyz"'])("recovers an unsupported import filename %s", async filename => {
  const scene = (await evaluateScad(`import(${filename});cube();`, { filename: "/models/main.scad" })).scene;
  const diagnostics: Diagnostic[] = [];
  const geometry = await buildGeometry(scene, {
    readFile: async () => { throw new Error("Unsupported imports must not read files"); },
    onDiagnostic: d => diagnostics.push(d)
  });
  if (geometry?.dimension !== 3) throw new Error("Expected the surviving cube");
  expect(meshVolume(geometry)).toBeCloseTo(1, 10);
  expect(diagnostics).toEqual([{ severity: "error", message: expect.stringContaining("Unsupported file format"), location: expect.objectContaining({ file: "/models/main.scad", line: 1 }) }]);
  const reason = new Error("reject unsupported import");
  await expect(buildGeometry(scene, { onDiagnostic: () => { throw reason; } })).rejects.toBe(reason);
});

test.each(["", "undef", '""'])("recovers an empty surface filename %s without reading the containing directory", async filename => {
  const diagnostics: Diagnostic[] = [];
  const scene = (await evaluateScad(`surface(${filename});cube();`)).scene;
  const geometry = await buildGeometry(scene, { onDiagnostic: d => diagnostics.push(d) });
  if (geometry?.dimension !== 3) throw new Error("Expected the surviving cube");
  expect(meshVolume(geometry)).toBeCloseTo(1, 10);
  expect(diagnostics).toEqual([{ severity: "warning", message: "The file '' couldn't be opened.", location: expect.any(Object) }]);
});

test.each([["3", "3"], ["true", "true"], ["[1,2]", "[1, 2]"]] as const)("converts surface filename %s using SCAD formatting", async (expression, filename) => {
  const paths: string[] = [];
  const scene = (await evaluateScad(`surface(${expression});`, { filename: "/models/main.scad" })).scene;
  const geometry = await buildGeometry(scene, { readFile: async path => { paths.push(path); return new TextEncoder().encode("1 1\n1 1\n"); } });
  expect(paths).toEqual([`/models/${filename}`]);
  expect(geometry?.dimension).toBe(3);
});
