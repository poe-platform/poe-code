import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, identical input and -depth 8 raw output.

  it.each([
    { space: "srgb", tuple: "1,+2,3", output: "rgb", hex: "010300" },
    { space: "srgb", tuple: "1,-2,3", output: "rgb", hex: "010300" },
    { space: "srgb", tuple: "-1,2,3", output: "rgb", hex: "020300" },
    { space: "srgb", tuple: "1,2,3", output: "rgb", hex: "010203" },
    { space: "srgba", tuple: "1,-2,3,4", output: "rgba", hex: "01030400" },
    { space: "srgba", tuple: "1,2,3,-4", output: "rgba", hex: "01020300" },
    { space: "gray", tuple: "-1", output: "rgba", hex: "000000ff" },
    { space: "graya", tuple: "-1,2", output: "rgba", hex: "02020200" },
    { space: "cmyk", tuple: "1,-2,3,4", output: "cmyk", hex: "01030400" },
  ])(`reads signed $space TXT ($tuple) via sync`, async ({ space, tuple, output, hex }) => {
    const bytes = new TextEncoder().encode(`# ImageMagick pixel enumeration: 1,1,0,255,${space}\n0,0: (${tuple})\n`);
    const files = new Map([["/in.txt", bytes]]);

    const args = ["/in.txt", "-depth", "8", `${output}:/out.raw`];
    {
      const result = runConvertCliSync(args, files);
      expect(result).toEqual({ exitCode: 0, stderr: "", stdout: "" });
    }
    const pixels = files.get("/out.raw")!;
    expect(Buffer.from(pixels).toString("hex")).toBe(hex);
  });
