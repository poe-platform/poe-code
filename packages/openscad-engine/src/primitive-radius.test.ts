import { expect, test } from "vitest";
import { buildGeometry, evaluateScad } from "./index.js";
import type { Diagnostic } from "./ast.js";
import native from "./primitive-radius.native.json" with { type: "json" };

// Parameter defaults and diagnostics recorded from OpenSCAD 2026.11-RC1.
test.each(native)("matches native primitive radius arguments: $source", async ({ source, normalized, warnings }) => {
  const diagnostics: Diagnostic[] = [];
  const actual = await buildGeometry((await evaluateScad(source)).scene, { onDiagnostic: diagnostic => diagnostics.push(diagnostic) });
  const expected = await buildGeometry((await evaluateScad(normalized)).scene);
  expect(actual).toEqual(expected);
  expect(diagnostics.map(entry => entry.message)).toEqual(warnings);
  expect(diagnostics.every(entry => entry.location.file === "<input>" && entry.location.line === 1)).toBe(true);
});
