import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    {magic: "P6", maxval: 65536, raster: "000080000000800000008000"},
    {magic: "P6", maxval: 65535, raster: "800080008000"},
    {magic: "P5", maxval: 65536, raster: "00008000"}
  ])(`sync: converts $magic MAXVAL=$maxval to native 16-bit gray`, async ({magic, maxval, raster}) => {
    // ImageMagick 7.1.2-35 Q16-HDRI produces 8000 for each neutral pixel.
    const input = Buffer.concat([Buffer.from(`${magic}\n1 1\n${maxval}\n`), Buffer.from(raster, "hex")]);
    const files = new Map([["/in.pnm", input]]);

    const argv = ["/in.pnm", "-depth", "16", "-endian", "MSB", "gray:-"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array()).toString("hex")).toBe("8000");
  });
