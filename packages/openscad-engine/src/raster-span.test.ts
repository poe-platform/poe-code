import { expect, test } from "vitest";
import { renderImage, type RenderOptions } from "./render.js";
import type { Vec3 } from "./mesh.js";
import recorded from "./raster-span.recorded.json" with { type: "json" };

test.each(recorded.cases)("preserves rasterized pixel bytes: $name", async reference => {
  const image = await renderImage({
    dimension: 3, vertices: reference.vertices as Vec3[], faces: [{ vertices: [0,1,2] }],
  }, reference.options as RenderOptions);
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(image.pixels));
  expect(Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")).toBe(reference.sha256);
});

test("renders thin diagonal triangles within a budget proportional to their covered pixels", async () => {
  const image = await renderImage({
    dimension: 3,
    vertices: [[-1,-1,0], [1,1,0], [1,0.9,0]],
    faces: [{ vertices: [0,1,2] }],
  }, {
    width: 64, height: 64, maxOperations: 6000,
    background: [0,0,0,0], lighting: false,
    camera: { eye: [0,0,3], target: [0,0,0], up: [0,1,0], height: 2 },
  });
  // Pixel bytes recorded from the original full bounding-box rasterizer.
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(image.pixels));
  expect(Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join(""))
    .toBe("b7918d19ef82ac9429412922a334dcebefae7acf50fba0445460c9b9ed420556");
});
