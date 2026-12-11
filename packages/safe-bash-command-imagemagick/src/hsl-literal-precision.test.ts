import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  it.each([
    { name: "HSL canvas", input: "hsl(100,30%,40%)", operations: [], expected: "5c29851e47aeffff" },
    { name: "HSL colorize fill", input: "#4278a280", operations: ["-fill", "hsl(100,30%,40%)", "-colorize", "100"], expected: "5c29851e47ae8080" },
    { name: "HSL tint fill", input: "#4278a280", operations: ["-fill", "hsl(100,30%,40%)", "-tint", "30"], expected: "000028b547608080" },
    { name: "first hue sector", input: "hsl(20,30%,40%)", operations: [], expected: "851e5c2947aeffff" },
    { name: "third hue sector", input: "hsl(140,30%,40%)", operations: [], expected: "47ae851e5c29ffff" },
    { name: "fourth hue sector", input: "hsl(200,30%,40%)", operations: [], expected: "47ae70a3851effff" },
    { name: "fifth hue sector", input: "hsl(260,30%,40%)", operations: [], expected: "5c2947ae851effff" },
    { name: "negative hue", input: "hsl(-40,30%,40%)", operations: [], expected: "851e47ae70a3ffff" },
    { name: "wrapped hue", input: "hsl(460,30%,40%)", operations: [], expected: "5c29851e47aeffff" },
    { name: "achromatic HSL", input: "hsl(100,0%,40%)", operations: [], expected: "666666666666ffff" },
    { name: "fractional alpha", input: "hsla(100,30%,40%,0.25)", operations: [], expected: "5c29851e47ae4000" },
    { name: "hex control", input: "#d65541", operations: [], expected: "d6d655554141ffff" }
  ])(`preserves fractional literal samples (sync, $name)`, async ({ input, operations, expected }) => {
    // ImageMagick Q16-HDRI, MSB RGBA16 output.
    const files = new Map<string, Uint8Array>();

    const args = [`xc:${input}`, ...operations, "-depth", "16", "-endian", "MSB", "rgba:/pixel.raw"];

    const result = runConvertCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = files.get("/pixel.raw")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
  });
