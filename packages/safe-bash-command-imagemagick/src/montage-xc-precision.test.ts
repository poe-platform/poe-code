import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// Complete Netpbm output from ImageMagick 7.1.2-35 Q16-HDRI.

  it.each([
    { input: "xc:#123412341234", geometry: ["-geometry", "+0+0"], depth: "16", format: "pgm", hex: "50350a3120310a36353533350a1234" },
    { input: "xc:#123412341234", geometry: [], depth: "16", format: "ppm", hex: "50360a3120310a36353533350a123412341234" },
    { input: "xc:#121212", geometry: [], depth: "16", format: "pgm", hex: "50350a3120310a36353533350a1212" },
    { input: "xc:#123412341234", geometry: [], depth: "8", format: "pgm", hex: "50350a3120310a3235350a12" },
    { input: "canvas:#123456789abc", geometry: [], depth: "16", format: "ppm", hex: "50360a3120310a36353533350a123456789abc" },
  ])(`sync: preserves montage color precision: $input $geometry $depth $format`, async ({ input, geometry, depth, format, hex }) => {
    const args = ["-tile", "x1", "-geometry", "1x1+0+0", ...geometry, input, "-depth", depth, `${format}:-`];

    let output: Uint8Array;
    {
      const result = runMontageCliSync(args, new Map());
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    expect(Buffer.from(output).toString("hex")).toBe(hex);
  });
