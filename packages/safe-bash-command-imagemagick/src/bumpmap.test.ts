import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runCompositeCliSync, runConvertCliSync } from "./index.js";

const cases = [
  { source: [128, 128, 128, 255], alpha: 255, expected: [50, 75, 100, 128] },
  { source: [0, 0, 0, 255], alpha: 255, expected: [0, 0, 0, 0] },
  { source: [255, 255, 255, 255], alpha: 255, expected: [100, 150, 200, 255] },
  { source: [255, 0, 0, 255], alpha: 102, expected: [21, 32, 43, 22] },
  { source: [128, 128, 128, 128], alpha: 102, expected: [50, 75, 100, 51] },
  { source: [128, 128, 128, 0], alpha: 102, expected: [100, 150, 200, 51] },
];

  for (const composite of [false, true]) {
    it.each(cases)(`Bumpmap sync composite=${composite} source=$source alpha=$alpha`, async ({ source, alpha, expected }) => {
      const files = new Map<string, Uint8Array>();

      for (const [path, pixels] of [["/overlay.png", source], ["/base.png", [100, 150, 200, alpha]]] as const) {
        const bytes = await sharp(new Uint8Array(pixels), { raw: { width: 1, height: 1, channels: 4 } }).png().toBuffer();
        files.set(path, bytes);

      }
      const args = composite
        ? ["-compose", "Bumpmap", "/overlay.png", "/base.png", "/out.png"]
        : ["/base.png", "/overlay.png", "-compose", "Bumpmap", "-composite", "/out.png"];

      const result = (composite ? runCompositeCliSync : runConvertCliSync)(args, files);
      expect(result.exitCode).toBe(0);
      expect([...decodeImage(files.get("/out.png")!).data]).toEqual(expected);
    });
  }
