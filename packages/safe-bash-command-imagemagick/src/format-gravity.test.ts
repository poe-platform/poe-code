import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const inputs = ["-size", "2x3", "xc:#8040c080", "-size", "3x2", "xc:#30905040"];

// Native ImageMagick 7.1.2-35 Q16-HDRI output for the two-frame reproductions.

  it.each([
    { args: [...inputs, "-gravity", "East"], expected: "East;East;" },
    { args: [...inputs, "-gravity", "East", "-append"], expected: "East;" },
    { args: [...inputs, "-gravity", "East", "+append"], expected: "East;" },
    { args: inputs, expected: ";;" },
    { args: [...inputs, "-append"], expected: ";" },
    { args: ["-gravity", "east", ...inputs], expected: "east;east;" },
    { args: [...inputs, "-gravity", "East", "+gravity"], expected: "none;none;" },
    { args: [...inputs, "-gravity", "East", "+gravity", "-append"], expected: "none;" },
    { args: [...inputs, "-gravity", "East", "-gravity", "SouthWest"], expected: "SouthWest;SouthWest;" },
    { args: ["-respect-parentheses", "(", "xc:red", "-gravity", "NorthEast", ")", "xc:blue"], expected: ";;" },
    { args: ["-respect-parentheses", "(", "xc:red", "-gravity", "NorthEast", ")", "xc:blue", "-append"], expected: ";" }
  ])(`formats active gravity (sync): $args`, async ({ args, expected }) => {

    const keep = new TextEncoder().encode("KEEP");

    const files = new Map([["out", keep]]);
    const argv = [...args, "-format", "%[gravity];", "info:out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      expected.includes(";;") || expected === ";" ? "magick: unknown image property '%[gravity]'\n" : ""
    );
    const output = files.get("out")!;
    expect(new TextDecoder().decode(output)).toBe(expected);
  });
