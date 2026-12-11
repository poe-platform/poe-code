import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: pixel text retains the working alpha;
// extracting it as Q16 gray still produces 0x5715.
const cases = [
  { alpha: ["Copy"], text: "srgba(128,80,32,0.340167)" },
  { alpha: ["Shape"], text: "srgba(255,255,255,0.340167)" },
  { alpha: ["Copy", "Activate"], text: "srgba(128,80,32,0.340167)" },
  { alpha: ["On"], text: "srgba(128,80,32,0.501961)" },
  { alpha: ["Copy", "extract"], text: undefined },
  { alpha: ["Shape", "extract"], text: undefined }
];

  it.each(cases)(`sync: preserves alpha precision for $alpha`, async ({ alpha, text }) => {

    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const args = ["xc:#80502080", ...alpha.flatMap(value => ["-alpha", value]),
      ...(text === undefined ? ["-endian", "MSB", "-depth", "16", "gray:/out"]
        : ["-format", "%[pixel:p{0,0}]", "info:/out"])];
    let result;
    {
      result = runMagickCliSync(args, files);
    }
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const bytes = files.get("/out")!;
    if (text === undefined) expect(bytes).toEqual(Uint8Array.of(0x57, 0x15));
    else expect(new TextDecoder().decode(bytes)).toBe(text);
  });
