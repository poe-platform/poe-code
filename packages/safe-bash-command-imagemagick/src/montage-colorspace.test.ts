import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// Complete RGB8/PGM8 output from ImageMagick 7.1.2-35 Q16-HDRI.

  it.each([
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-colorspace", "Gray"], format: "rgb", hex: "363636b6b6b6121212" },
    { inputs: ["-colorspace", "Gray", "xc:red", "xc:lime", "xc:blue"], format: "rgb", hex: "363636b6b6b6121212" },
    { inputs: ["xc:red", "-colorspace", "Gray", "xc:blue"], format: "rgb", hex: "363636121212" },
    { inputs: ["xc:red", "-colorspace", "Gray", "-colorspace", "Gray"], format: "rgb", hex: "363636" },
    { inputs: ["xc:red", "(", "xc:lime", "-colorspace", "Gray", ")", "xc:blue"], format: "rgb", hex: "ff0000b6b6b60000ff" },
    { inputs: ["xc:red", "xc:lime", "xc:blue"], format: "pgm", hex: "50350a3320310a3235350a36b612" },
    { inputs: ["xc:red", "xc:lime", "xc:blue"], format: "rgb", hex: "ff000000ff000000ff" },
  ])(`sync: converts montage input colors before $format output: $inputs`, async ({ inputs, format, hex }) => {
    const args = ["-tile", "x1", "-geometry", "1x1+0+0", ...inputs, "-depth", "8", `${format}:-`];

    let output: Uint8Array;
    {
      const result = runMontageCliSync(args, new Map());
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    expect(Buffer.from(output).toString("hex")).toBe(hex);
  });

  it.each([
    { args: ["xc:red", "-colorspace"], error: "missing argument for -colorspace" },
    { args: ["xc:red", "-colorspace", "invalid", "out.rgb"], error: "unrecognized colorspace 'invalid'" },
  ])(`sync: rejects invalid montage colorspace without overwriting output: $args`, async ({ args, error }) => {
    const original = new Uint8Array([1, 2, 3]);
    const files = new Map([["out.rgb", original]]);

    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: `montage: ${error}\n` });
    expect(files.get("out.rgb")).toEqual(original);
  });
