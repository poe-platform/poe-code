import { expect, test } from "vitest";
import { evaluateScad, buildGeometry, meshBounds, meshVolume } from "./index.js";
import fonts from "./cff-composite-fixtures.json" with { type: "json" };
import native from "./cff-composite.native.json" with { type: "json" };

test.each(native)("matches native CFF endchar composition: $name $letters $direction", async row => {
  const bytes = Uint8Array.from(atob(fonts.fonts.find(font => font.name === row.name)!.base64), character => character.charCodeAt(0));
  const evaluated = await evaluateScad(`use <font.otf>linear_extrude(2)text("${row.letters}",font="SCAD CFF Composite",direction="${row.direction}",$fn=32);`, { readFile: async () => bytes });
  const mesh = await buildGeometry(evaluated.scene, { fonts: evaluated.fonts });
  if (mesh?.dimension !== 3) throw new Error("Expected extruded text");
  expect(Math.abs(meshVolume(mesh) - row.volume) / row.volume).toBeLessThan(1e-5);
  const bounds = meshBounds(mesh);
  for (let i = 0; i < 3; i++) { expect(bounds.min[i]).toBeCloseTo(row.bounds.min[i]!, 3); expect(bounds.max[i]).toBeCloseTo(row.bounds.max[i]!, 3); }
});
