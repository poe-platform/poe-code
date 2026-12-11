import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  it.each(["", "0a", "716f696600000001000000010300feffffff0000000000000001"])(
    `reads only the first complete QOI (sync, suffix=%s)`, async suffix => {
    // Native ImageMagick returns 804020ff for each input, including concatenated images.
    const input = Buffer.from(`716f696600000001000000010300fe8040200000000000000001${suffix}`, "hex");
    const files = new Map([["/input.qoi", input]]);

    const args = ["/input.qoi", "-depth", "8", "rgba:/pixel.raw"];

    const result = runConvertCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = files.get("/pixel.raw")!;
    expect(Array.from(output)).toEqual([128, 64, 32, 255]);
  });
