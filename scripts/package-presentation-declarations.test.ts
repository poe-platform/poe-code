import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

it.each(["retained-inspection", "retained-diff", "retained-media", "retained-fonts", "retained-object-extraction", "retained-run-formatting", "retained-paragraph-formatting", "retained-objects", "retained-shape-geometry"])("resolves emitted presentation %s types without checkout aliases", entry => {
  const filename = fileURLToPath(new URL(`../packages/safe-bash-presentation-engine/dist/${entry}.d.ts`, import.meta.url));
  const specifiers = ts.preProcessFile(readFileSync(filename, "utf8")).importedFiles.map(entry => entry.fileName);
  expect(specifiers.length).toBeGreaterThan(0);
  for (const specifier of specifiers) {
    const resolution = ts.resolveModuleName(specifier, filename, {
      module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext,
    }, ts.sys);
    expect(resolution.resolvedModule, specifier).toBeDefined();
  }
});
