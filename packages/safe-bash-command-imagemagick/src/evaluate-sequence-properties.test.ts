import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// RGB8 output from ImageMagick 7.1.2-35 Q16-HDRI.

  it.each([
    { property: "option:op", value: "Sum", operator: "%[op]", valid: true },
    { property: "option:op", value: "Sum", operator: "%[option:op]", valid: true },
    { property: "op", value: "Sum", operator: "%[op]", valid: true },
    { property: "option:op", value: "Sum", operator: "Sum", valid: true },
    { property: "option:op", value: "Sum", operator: "bogus", valid: false },
    { property: "option:op", value: "bogus", operator: "%[op]", valid: false },
  ])(`sync: evaluates $operator with $property=$value`, async ({ property, value, operator, valid }) => {
    const encoder = new TextEncoder();
    const previous = encoder.encode("KEEP");
    const files = new Map([
      ["/a.ppm", encoder.encode("P3\n2 1\n255\n13 30 79 235 153 61\n")],
      ["/c.ppm", encoder.encode("P3\n2 1\n255\n52 73 91 114 137 180\n")],
      ["/out", previous],
    ]);

    const args = ["/a.ppm", "/c.ppm", "-set", property, value,
      "-evaluate-sequence", operator, "-depth", "8", "rgb:/out"];

    const result = runMagickCliSync(args, files);
    expect(result, JSON.stringify(result)).toMatchObject({ exitCode: valid ? 0 : 1 });
    const output = files.get("/out")!;
    expect(output).toEqual(valid ? Uint8Array.from([65, 103, 170, 255, 255, 241]) : previous);
    if (!valid) expect(result.stderr).toContain("unrecognized evaluate operator");
  });
