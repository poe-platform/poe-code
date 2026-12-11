import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

const cases = [
  { modes: ["DstOut", "DestOut"], base: "blue", source: "red", rgb: [0, 0, 0], alpha: 0 },
  { modes: ["SrcIn", "In"], base: "blue", source: "#ff000080", rgb: [128, 0, 0], alpha: 128 },
  { modes: ["DstIn", "DestIn"], base: "blue", source: "#ff000080", rgb: [0, 0, 255], alpha: 128 },
  { modes: ["SrcOut", "Out"], base: "blue", source: "#ff000080", rgb: [0, 0, 0], alpha: 0 },
  { modes: ["DstOut", "DestOut"], base: "blue", source: "#ff000080", rgb: [0, 0, 255], alpha: 127 },
  { modes: ["Blend"], base: "#203060", source: "#e0502080", rgb: [96, 59, 75], alpha: 192 },
];

for (const alphaOn of [false, true])
for (const { modes, base, source, rgb, alpha } of cases)
for (const mode of modes) {
  it(`sync: ${mode} preserves destination alpha enabled=${alphaOn}`, async () => {

    const files = new Map<string, Uint8Array>();
    const args = ["-size", "1x1", `xc:${base}`, ...(alphaOn ? ["-alpha", "on"] : []),
      "-size", "1x1", `xc:${source}`, "-define", "compose:args=50", "-compose", mode, "-composite", "-depth", "8"];
    const result = runMagickCliSync([...args, "/out.png"], files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = decodeImage(files.get("/out.png")!);
    expect(output.data[3]).toBe(alphaOn ? alpha : 255);
    for (let channel = 0; channel < 3; channel++) {
      expect(Math.abs(output.data[channel]! - rgb[channel]!)).toBeLessThanOrEqual(mode === "Blend" ? 1 : 0);
    }
    expect(output.hasAlpha).toBe(alphaOn);

  });
}
