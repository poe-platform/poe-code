import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds } from "./index.js";
import type { Diagnostic } from "./ast.js";

// Dimensions and warnings recorded from OpenSCAD 2026.11-RC1 CSG exports.
test.each([
  ["square", "[2,undef]", [1,1,1]],
  ["square", "[2,3,4]", [1,1,1]],
  ["square", "[2]", [1,1,1]],
  ["square", "true", [1,1,1]],
  ["cube", "[2,undef,4]", [2,1,1]],
  ["cube", "[undef,3,4]", [1,1,1]],
  ["cube", "[2,3,undef]", [2,3,1]],
  ["cube", "[2,3]", [1,1,1]],
  ["cube", "[2,3,4,5]", [1,1,1]],
  ["cube", "true", [1,1,1]]
] as const)("preserves native %s size defaults for %s", async (operation, size, expected) => {
  const source = `${operation === "square" ? "linear_extrude(1)" : ""}${operation}(${size});`;
  const diagnostics: Diagnostic[] = [];
  const result = await buildGeometry((await evaluateScad(source)).scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  if (result?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshBounds(result)).toEqual({ min: [0,0,0], max: expected });
  expect(diagnostics).toMatchObject([{ severity: "warning", message: expect.stringContaining(`Unable to convert ${operation}(size=`), location: { line: 1 } }]);
});

test.each(["square", "cube"])("accepts omitted and undefined %s size without a warning", async operation => {
  for (const size of ["", "undef"]) {
    const diagnostics: Diagnostic[] = [];
    const result = await buildGeometry((await evaluateScad(`${operation === "square" ? "linear_extrude(1)" : ""}${operation}(${size});`)).scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
    if (result?.dimension !== 3) throw new Error("Expected a solid");
    expect(meshBounds(result).max).toEqual([1,1,1]);
    expect(diagnostics).toEqual([]);
  }
});
