import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: in.txt -precision 12 -format '%z/%[fx:p{0,0}.r]' info:

  it.each([
    [7, "3/0.1428571386"],
    [15, "4/0.0666666666667"],
    [100, "7/0.00787401572603"],
    [255, "8/0.00392156862745"],
    [256, "8/0.00392156862745"],
    [65535, "16/1.52590218967e-05"]
  ])(`reads TXT maximum %s with native depth and sample scaling (sync)`, async (maximum, stdout) => {
    const bytes = new TextEncoder().encode(`# ImageMagick pixel enumeration: 1,1,0,${maximum},srgb\n0,0: (1,0,0)\n`);
    const files = new Map([["/in.txt", bytes]]);
    const args = ["/in.txt", "-precision", "12", "-format", "%z/%[fx:p{0,0}.r]", "info:"];

    const result = runConvertCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout });
  });
