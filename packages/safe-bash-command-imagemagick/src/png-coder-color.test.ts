import { expect, it } from "vitest";
import { encodePngImage } from "@poe-code/image-ast";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

for (const coder of ["PNG24", "PNG32", "PNG48", "PNG64"])
for (const [color, depth] of [[0, 2], [0, 16], [3, 2], [3, 4], ...(["PNG24", "PNG32"].includes(coder) ? [[3, undefined]] : [])]) {
  it(`honors explicit color=${color}, depth=${depth} with ${coder} (sync)`, async () => {
    const source = Buffer.from("P5\n2 1\n255\n\x00\xff", "latin1");
    const files = new Map<string, Uint8Array>([["/input.pgm", source]]);

    const argv = ["/input.pgm", "-define", `png:color-type=${color}`, ...(depth === undefined ? [] : ["-define", `png:bit-depth=${depth}`]), `${coder}:/out.png`];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out.png")!;
    expect([bytes[24], bytes[25]]).toEqual([depth ?? 8, color]);
    expect(Array.from(decodeImage(bytes).data)).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);
  });
}

for (const coder of ["PNG24", "PNG32", "PNG48", "PNG64"])
for (const depth of [8, 16])
for (const alphaOff of [false, true])
for (const gray of [false, true]) {
  it(`classifies RGBA pixels for gray override: ${coder}, ${depth}, alphaOff=${alphaOff}, gray=${gray} (sync)`, async () => {
    const data = Uint8Array.of(64, gray ? 64 : 128, 64, 128, 192, 192, 192, 255);
    const source = encodePngImage({ width: 2, height: 1, data, format: "png", space: "srgb",
      channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { pngColorType: 6 });
    expect(source[25]).toBe(6);
    const files = new Map([["/input.png", source]]);

    const argv = ["/input.png", ...(alphaOff ? ["-alpha", "off"] : []), "-define", "png:color-type=0",
      "-define", `png:bit-depth=${depth}`, "-write", `${coder}:/intermediate.png`, `${coder}:/out.png`];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    for (const path of ["/intermediate.png", "/out.png"]) {
      const bytes = files.get(path)!;
      expect([bytes[24], bytes[25]]).toEqual([depth, gray ? 0 : 2]);
      if (alphaOff) expect(Array.from(decodeImage(bytes).data)).toEqual([64, gray ? 64 : 128, 64, 255, 192, 192, 192, 255]);
    }
  });
}
