import { expect, test } from "vitest";
import { evaluateScad } from "./evaluate.js";
import { buildGeometry } from "./geometry.js";
import { renderImage, type Camera } from "./render.js";
import fixtures from "./render-lighting.native.json" with { type: "json" };

for (const dimension of [2,3]) test.each(dimension === 2 ? fixtures.planarSamples : fixtures.samples)(`matches native ${dimension}D camera-relative lighting at $rotation degrees`, async fixture => {
  const x = fixture.rotation[0]! * Math.PI / 180, y = fixture.rotation[1]! * Math.PI / 180;
  const camera: Camera = {
    eye: [100 * Math.sin(y) * Math.cos(x), -100 * Math.sin(x), 100 * Math.cos(y) * Math.cos(x)],
    target: [0,0,0], up: [Math.sin(y) * Math.sin(x), Math.cos(x), Math.cos(y) * Math.sin(x)],
    projection: "orthographic", height: 200 * Math.tan(Math.PI / 16)
  };
  const geometry = (await buildGeometry((await evaluateScad(dimension === 2 ? fixtures.planarSource : fixtures.source)).scene))!;
  const image = await renderImage(geometry, { width: 80, height: 80, camera, ...(dimension === 2 ? { lighting: true } : {}) });
  for (const [channel, expected] of fixture.rgb.entries()) expect(Math.abs(image.pixels[(40 * 80 + 40) * 4 + channel]! - expected)).toBeLessThanOrEqual(1);
});
