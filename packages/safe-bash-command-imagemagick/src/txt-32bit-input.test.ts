import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI with identical TXT bytes and arguments.

  it.each([
    { maximum: 4294967295, space: "srgb", values: "1,0,0", format: "%z/%[fx:p{0,0}.r]", stdout: "32/2.32830643654e-10" },
    { maximum: 65535, space: "srgb", values: "1,0,0", format: "%z/%[fx:p{0,0}.r]", stdout: "16/1.52590218967e-05" },
    { maximum: 255, space: "srgb", values: "1,0,0", format: "%z/%[fx:p{0,0}.r]", stdout: "8/0.00392156862745" },
    { maximum: 4294967295, space: "srgba", values: "4294967295,0,0,1", format: "%z/%[fx:p{0,0}.r]/%[fx:p{0,0}.a]", stdout: "32/1/2.32830643654e-10" },
  ])(`reads $maximum TXT sample ranges via sync: $space`, async ({ maximum, space, values, format, stdout }) => {
    const bytes = new TextEncoder().encode(`# ImageMagick pixel enumeration: 1,1,0,${maximum},${space}\n0,0: (${values})\n`);
    const files = new Map([["/in.txt", bytes]]);

    const args = ["/in.txt", "-precision", "12", "-format", format, "info:"];

    const result = runConvertCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout });
  });
