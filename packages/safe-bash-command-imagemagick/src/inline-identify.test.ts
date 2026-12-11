import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    { name: "current format and image order", args: ["-size", "2x1", "xc:red", "-size", "3x1", "xc:blue", "-format", "%p:%w;", "-identify", "-format", "END", "info:"], stdout: "0:2;1:3;ENDEND" },
    { name: "repeated reports around an image edit", args: ["xc:red", "xc:blue", "-format", "%p:%[pixel:p{0,0}];", "-identify", "-negate", "-identify", "-depth", "8", "rgb:end.raw"], stdout: "0:srgb(255,0,0);1:srgb(0,0,255);0:srgb(0,255,255);1:srgb(255,255,0);", pixels: [0, 255, 255, 255, 255, 0] },
    { name: "current list inside parentheses", args: ["xc:red", "-format", "%p:%w;", "(", "-size", "3x1", "xc:blue", "-identify", ")", "-identify", "null:"], stdout: "0:3;0:1;1:3;" },
    { name: "input names in a custom format", args: ["xc:red", "xc:blue", "-format", "%i:%p;", "-identify", "null:"], stdout: "red:0;blue:1;" },
    { name: "an explicitly empty format", args: ["xc:red", "-format", "", "-identify", "-format", "END", "info:"], stdout: "END" },
    { name: "default identification lines", args: ["xc:red", "xc:blue", "-identify", "-depth", "8", "rgb:end.raw"], pixels: [255, 0, 0, 0, 0, 255] }
  ])(`sync inline -identify preserves $name`, async ({ args, stdout: expected, pixels }) => {
    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    if (expected !== undefined) expect(result.stdout).toBe(expected);
    else {
      const lines = result.stdout.trimEnd().split("\n");
      expect(lines).toHaveLength(2);
      for (const [index, color] of ["red", "blue"].entries()) {
        expect(lines[index]).toContain(`${color} XC 1x1 1x1+0+0 16-bit sRGB`);
      }
    }
    if (pixels) expect(files.get("end.raw")).toEqual(new Uint8Array(pixels));
    expect([...files.keys()]).toEqual(pixels ? ["end.raw"] : []);
  });
