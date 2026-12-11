import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

  for (const scenario of ["forward", "reverse", "missing", "unmasked", "gray", "partial"] as const) {
    it(`sync: standalone composite honors ${scenario} mask`, async () => {
      const png = (data: number[], hasAlpha = true) => encodeImage({ width: 2, height: 1,
        data: Uint8Array.from(data), hasAlpha, channels: hasAlpha ? 4 : 3,
        format: "png", space: "srgb", depth: "uchar", density: 72 }, { format: "png" }).data;
      const red = [255, 0, 0, 255], blue = [0, 0, 255, 255];
      const files = new Map([
        ["/a.png", png(scenario === "partial" ? [255, 0, 0, 128, 255, 0, 0, 128] : [...red, ...red])],
        ["/b.png", png([...blue, ...blue])],
        ["/mask.png", png(scenario === "reverse" ? [255, 255, 255, 255, 0, 0, 0, 0]
          : scenario === "partial" ? [255, 255, 255, 128, 255, 255, 255, 128]
          : scenario === "gray" ? [0, 0, 0, 255, 255, 255, 255, 255]
          : [0, 0, 0, 0, 255, 255, 255, 255], scenario !== "gray")],
      ]);

      const args = ["composite", "/a.png", "/b.png", ...(scenario === "unmasked" ? [] : [scenario === "missing" ? "/absent.png" : "/mask.png"]), "/out.png"];
      const result = runMagickCliSync(args, files);
      expect(result.exitCode).toBe(scenario === "missing" ? 1 : 0);
      if (scenario === "missing") {
        expect(files.has("/out.png")).toBe(false);
        return;
      }
      const output = decodeImage(files.get("/out.png")!);
      expect([...output.data]).toEqual(scenario === "unmasked" ? [...red, ...red]
        : scenario === "reverse" ? [...red, ...blue]
        : scenario === "partial" ? [64, 0, 191, 255, 64, 0, 191, 255] : [...blue, ...red]);
    });
  }
