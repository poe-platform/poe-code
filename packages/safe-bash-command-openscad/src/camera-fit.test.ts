import { expect, test } from "vitest";
import { buildGeometry, evaluateScad, renderImage } from "openscad-engine";
import { imageCamera } from "./camera.js";
import { parseArguments } from "./arguments.js";
import fixtures from "./camera-fit.native.json" with { type: "json" };

test.each(fixtures.cases)("matches native camera fitting: $camera $size $projection $flags", async fixture => {
  const geometry = await buildGeometry((await evaluateScad(fixtures.source)).scene);
  if (!geometry) throw new Error("Expected model");
  const args = parseArguments(["model.scad", "-o", "model.png", "--imgsize=" + fixture.size, ...(fixture.projection ? ["--projection=" + fixture.projection] : []),
    ...(fixture.camera ? ["--camera=" + fixture.camera] : []), ...fixture.flags]);
  const camera = imageCamera(geometry, args);
  expect(camera.target).toEqual(fixture.native.translation);
  expect(camera.projection).toBe(fixture.projection === "o" ? "orthographic" : "perspective");
  const distance = Math.hypot(...camera.eye.map((value, axis) => value - camera.target[axis]!));
  expect(distance).toBeCloseTo(fixture.native.distance, 9);
  expect(camera.fieldOfView).toBe(fixture.native.fov);
  expect(camera.height).toBeCloseTo(distance * 2 * Math.tan(Math.PI / 16), 9);
  if (fixture.pixelBounds) {
    const image = await renderImage(geometry, { width: args.width, height: args.height, camera });
    const background = image.pixels.slice(0, 3), bounds = [image.width, image.height, 0, 0];
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const offset = (y * image.width + x) * 4;
      if ([0,1,2].reduce((sum, channel) => sum + Math.abs(image.pixels[offset + channel]! - background[channel]!), 0) <= 50) continue;
      bounds[0] = Math.min(bounds[0]!, x); bounds[1] = Math.min(bounds[1]!, y);
      bounds[2] = Math.max(bounds[2]!, x + 1); bounds[3] = Math.max(bounds[3]!, y + 1);
    }
    for (let i = 0; i < 4; i++) expect(Math.abs(bounds[i]! - fixture.pixelBounds[i]!)).toBeLessThanOrEqual(1);
  }
});
