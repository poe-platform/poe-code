import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

// Complete P6 samples from ImageMagick 7.1.2-35 Q16-HDRI for the same raw bytes.
const samples = "102030405060708090a0b0c0";

  it.each([
    { options: [], expected: samples },
    { options: ["-interlace", "None"], expected: samples },
    { options: ["-interlace", "Line"], expected: "1030502040607090b080a0c0" },
    { options: ["-interlace", "Plane"], expected: "1050902060a03070b04080c0" },
    { options: ["-interlace", "pLaNe"], expected: "1050902060a03070b04080c0" },
    { options: ["-interlace", "Plane", "-interlace", "None"], expected: samples },
    { options: ["-interlace", "Line", "+interlace"], expected: samples }
  ])(`sync decodes raw RGB with $options`, async ({ options, expected }) => {
    const bytes = Buffer.from(samples, "hex");

    const files = new Map([["/colors", bytes]]);
    const args = ["-geometry", "+0+0", "-tile", "x1", "-size", "2x2", "-depth", "8",
      ...options, "rgb:/colors", "ppm:-"];
    const chunks: Uint8Array[] = [];

    const result = runMontageCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
    expect(Buffer.from(output!).toString("hex")).toBe("50360a3220320a3235350a" + expected);
  });

  it.each([
    { options: ["-interlace"], error: "missing argument for -interlace" },
    { options: ["-interlace", "invalid", "/sheet.ppm"], error: "unsupported interlace type 'invalid'" }
  ])(`sync rejects invalid interlace without replacing output: $options`, async ({ options, error }) => {
    const original = new TextEncoder().encode("original"), files = new Map([["/sheet.ppm", original]]);

    const args = ["xc:black", ...options];
    const result = runMontageCliSync(args, files);
    expect(result).toEqual({ exitCode: 1, stdout: "", stderr: `montage: ${error}\n` });
    expect(files.get("/sheet.ppm")).toEqual(original);
  });
