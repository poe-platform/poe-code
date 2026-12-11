import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// The first three cases reproduce complete P6 output from ImageMagick 7.1.2-35 Q16-HDRI.

  it.each([
    { inputs: ["-depth", "16", "rgb:one", "-depth", "8"], width: 1, maxval: 255, hex: "3478bc" },
    { inputs: ["-depth", "8", "rgb:one", "-depth", "16"], width: 2, maxval: 65535, hex: "12123434565678789a9abcbc" },
    { inputs: ["-depth", "8", "rgb:one"], width: 2, maxval: 255, hex: "123456789abc" },
    { inputs: ["rgb:one", "-depth", "8"], width: 1, maxval: 255, hex: "3478bc" },
    { inputs: ["-depth", "8", "+depth", "rgb:one", "-depth", "8"], width: 1, maxval: 255, hex: "3478bc" },
    { inputs: ["-depth", "8", "rgb:one", "+depth"], width: 2, maxval: 65535, hex: "12123434565678789a9abcbc" },
    { inputs: ["-depth", "16", "rgb:one", "-depth", "8", "rgb:one"], width: 3, maxval: 255, hex: "3478bc123456789abc" },
    { inputs: ["-depth", "16", "rgb:one", "-depth", "8", "rgb:one", "-reverse"], width: 3, maxval: 255, hex: "123456789abc3478bc" },
    { inputs: ["-depth", "16", "rgb:one", "-depth", "8", "+clone"], width: 2, maxval: 255, hex: "3478bc3478bc" },
  ])(`sync: preserves input depth independently of output depth: $inputs`, async ({ inputs, width, maxval, hex }) => {
    const bytes = Buffer.from("123456789abc", "hex");
    const args = ["-geometry", "+0+0", "-tile", "x1", "-size", "1x1", ...inputs, "ppm:-"];

    let output: Uint8Array;
    {
      const files = new Map([["one", bytes]]);
      const result = runMontageCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    expect(Buffer.from(output)).toEqual(Buffer.concat([
      Buffer.from(`P6\n${width} 1\n${maxval}\n`), Buffer.from(hex, "hex")
    ]));
  });
