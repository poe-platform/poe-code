import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, meshBounds, meshVolume } from "./index.js";
import fixtures from "./3mf-colors.native.json" with { type: "json" };

test.each(fixtures.cases)("imports native 3MF face colors: $name", async fixture => {
  const bytes = Uint8Array.from(atob(fixture.archive), c => c.charCodeAt(0));
  const { scene } = await evaluateScad('import("box.3mf");');
  const mesh = await buildGeometry(scene, { readFile: async () => bytes });
  if (mesh?.dimension !== 3) throw new Error("Expected a solid");
  expect(meshBounds(mesh)).toEqual({ min: [0, 0, 0], max: [2, 3, 4] });
  expect(meshVolume(mesh)).toBeCloseTo(24, 8);
  expect(mesh.faces).toHaveLength(12);
  for (const face of mesh.faces) expect(face.color).toEqual(fixture.color ?? undefined);
});
