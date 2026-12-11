import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reports a coder only on the first sheet.

  it.each([
    { inputs: ["xc:red", "/in.ppm"], tile: "2x1", format: "%m|%[magick];", stdout: "XC|XC;" },
    { inputs: ["/in.ppm", "xc:red"], tile: "2x1", format: "%m|%[magick];", stdout: "PPM|PPM;" },
    { inputs: ["/in.ppm", "xc:red"], tile: "1x1", format: "%m|%[magick];", stdout: "PPM|PPM;|;" },
    { inputs: ["xc:red", "/in.ppm"], tile: "1x1", format: "%m|%[magick];", stdout: "XC|XC;|;" },
    { inputs: ["/in.ppm", "/in.ppm"], tile: "1x1", format: "%m|%[magick];", stdout: "PPM|PPM;|;" },
    { inputs: ["/in.ppm", "xc:red"], tile: "2x1", format: "%wx%h", stdout: "3x1" }
  ])(`sync: formats montage $inputs with $tile and $format`, async ({ inputs, tile, format, stdout }) => {
    const bytes = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from([10, 20, 30, 90, 110, 130])]);

    const args = [...inputs, "-tile", tile, "-geometry", "+0+0", "-format", format, "info:"];
    {
      const files = new Map([["/in.ppm", bytes]]);
      const result = runMontageCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0, stdout, stderr: "" });
    }
  });
