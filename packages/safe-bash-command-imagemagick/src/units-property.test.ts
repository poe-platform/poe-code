import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  it.each(["PixelsPerCentimeter", "%[option:u]"])(`resolves units %s before reporting and encoding density (sync)`, async units => {

    const files = new Map<string, Uint8Array>();
    const args = ["xc:red", "-set", "option:u", "PixelsPerCentimeter", "-units", units,
      "-density", "100x50", "-write", "PNG24:/output.png", "-format", "%x/%y/%U", "info:-"];

    const result = runConvertCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0 });
    expect(result.stdout).toBe("100/50/PixelsPerCentimeter");
    const output = files.get("/output.png")!;
    const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
    const physical = [];
    for (let offset = 8; offset + 12 <= output.length; offset += view.getUint32(offset) + 12) {
      if (view.getUint32(offset + 4) === 0x70485973)
        physical.push([view.getUint32(offset + 8), view.getUint32(offset + 12), output[offset + 16]]);
    }
    expect(physical).toEqual([[10000, 5000, 1]]);
  });
