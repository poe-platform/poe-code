import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// RGBA8 output from ImageMagick 7.1.2-35 Q16-HDRI.

  it.each([
    { background: "none", modes: ["associate"], hex: "6e281080" },
    { background: "none", modes: ["disassociate"], hex: "ff9f40ff" },
    { background: "navy", modes: ["associate", "disassociate"], hex: "dc5020ff" },
    { background: "none", modes: [], hex: "dc502080" },
    { background: "none", modes: ["off"], hex: "dc5020ff" },
  ])(`sync: montage alpha $modes over $background`, async ({ background, modes, hex }) => {
    const argv = ["-geometry", "1x1+0+0", "-tile", "x1", "-background", background,
      "xc:#dc502080", ...modes.flatMap(mode => ["-alpha", mode]), "-depth", "8", "rgba:-"];

    let output: Uint8Array;
    {
      const files = new Map<string, Uint8Array>();
      const result = runMontageCliSync(argv, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    expect(Buffer.from(output).toString("hex")).toBe(hex);
  });
