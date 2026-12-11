import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const fixtures = [
  { path: "/tile.ppm", depth: 8, bytes: new TextEncoder().encode("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  255 255 255  128 64 32\n") },
  { path: "/solid.png", depth: 8, bytes: encodeImage({
    width: 2, height: 1, data: Uint8Array.from([64, 96, 128, 255, 64, 96, 128, 255]),
    format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
  }, { format: "png" }).data },
  { path: "/deep.png", depth: 16, bytes: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABEAIAAAAr0DSeAAAAFUlEQVQI12MUMgmrmLXnzYoUhTszACHGBfjAwcGSAAAAAElFTkSuQmCC", "base64") },
];

  for (const route of ["identify", "magick identify", "magick"] as const) {
    it.each(fixtures)(`sync ${route}: z is the image depth for $path`, async ({ path, bytes, depth }) => {

      const files = new Map([[path, bytes]]);
      const format = "%[fx:z]|%[fx:depth]|%z|%[fx:z*2]";
      const args = route === "magick" ? [path, "-format", format, "info:"] : ["-format", format, path];
      const magickArgs = route === "magick" ? args : ["identify", ...args];
      const expected = `${depth}|${depth}|${depth}|${depth * 2}`;
      let result;
      {
        const argv = route === "identify" ? args : magickArgs;
        result = (route === "identify" ? runIdentifyCliSync : runMagickCliSync)(argv, files);
      }
      expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });
  }
