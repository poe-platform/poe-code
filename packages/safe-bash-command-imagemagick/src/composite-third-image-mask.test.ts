import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

  it(`sync: consumes the third composite image as a black/gray/white mask`, async () => {
    const png = (pixels: number[]) => encodeImage({
      width: 3, height: 1, data: Uint8Array.from(pixels), hasAlpha: false,
      channels: 3, format: "png", space: "srgb", depth: "uchar", density: 72,
    }, { format: "png" }).data;
    const files = new Map([
      ["/dst.png", png([20, 80, 180, 255, 150, 70, 40, 255, 40, 160, 80, 255])],
      ["/src.png", png([250, 10, 30, 255, 10, 250, 30, 255, 10, 30, 250, 255])],
      ["/mask.png", png([0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255])],
    ]);

    const args = ["/dst.png", "/src.png", "/mask.png", "-compose", "Over", "-composite", "/out.png"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode, result.stderr).toBe(0);
    const output = files.get("/out.png")!;
    expect([...decodeImage(output).data]).toEqual([20, 80, 180, 255, 80, 160, 35, 255, 10, 30, 250, 255]);
    for (const path of ["/out-0.png", "/out-1.png"]) {
      expect(files.has(path)).toBe(false);
    }
  });
