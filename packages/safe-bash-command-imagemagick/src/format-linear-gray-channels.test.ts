import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete stdout from ImageMagick 7.1.2-35 Q16-HDRI, including channel spacing.

  it.each([
    { name: "opaque LinearGray", input: "xc:#808080", operations: ["-colorspace", "LinearGray"], expected: "LinearGray|lineargray  1.0" },
    { name: "LinearGray with alpha", input: "xc:#80808040", operations: ["-colorspace", "LinearGray"], expected: "LinearGray|lineargraya 2.0" },
    { name: "linear RGB", input: "xc:#808080", operations: ["-colorspace", "RGB"], expected: "RGB|rgb  3.0" },
    { name: "converted back to Gray", input: "xc:#808080", operations: ["-colorspace", "LinearGray", "-colorspace", "Gray"], expected: "Gray|gray  1.0" }
  ])(`sync: formats channels for $name`, async ({ input, operations, expected }) => {

    const argv = [input, ...operations, "-format", "%[colorspace]|%[channels]", "info:-"];
    let result;
    {
      result = runMagickCliSync(argv, new Map());
    }
    expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  });
