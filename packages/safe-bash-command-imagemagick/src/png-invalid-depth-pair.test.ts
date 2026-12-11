import { expect, it } from "vitest";
import { decodePngImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

  for (const destination of ["/out.png", "PNG00:/out.png", "PNG8:/out.png", "PNG24:/out.png", "PNG32:/out.png", "PNG48:/out.png", "PNG64:/out.png"]) {
    for (const write of [false, true]) {
      for (const regard of [false, true]) {
        const explicitPairs = ["/out.png", "PNG00:/out.png", "PNG8:/out.png"].includes(destination) ? [[3, 16], [2, 1], [2, 2], [2, 4], [6, 1], [6, 2], [6, 4]] : [[4, 1], [4, 2], [4, 4], [2, 1], [2, 2], [2, 4], [6, 1], [6, 2], [6, 4]];
        const impliedPairs = destination.startsWith("PNG8:") ? [[undefined, 16]] : ["/out.png", "PNG00:/out.png"].includes(destination) ? [] : [[undefined, 1], [undefined, 2], [undefined, 4]];
        it.each([...explicitPairs, ...impliedPairs])(`preserves output for color %s/depth %i (sync, write=${write}, regard=${regard}, output=${destination})`, async (color, depth) => {
          const sentinel = Buffer.from("QA destination sentinel");
          const files = new Map<string, Uint8Array>([["/out.png", sentinel]]);

          const argv = ["xc:black", "xc:white", "+append", ...(regard ? ["-regard-warnings"] : []), ...(color === undefined ? [] : ["-define", `png:color-type=${color}`]), "-define", `png:bit-depth=${depth}`, ...(write ? ["-write", destination, "-define", "png:bit-depth=8", "/final.png"] : [destination])];

          const result = runMagickCliSync(argv, files);
          expect(result.exitCode).toBe(1);
          expect(result.stderr).toContain("Invalid color type/bit depth combination in IHDR");
          const output = files.get("/out.png")!;
          expect(Buffer.from(output)).toEqual(sentinel);
          {
            expect(files.has("/final.png")).toBe(false);
          }
        });
      }
    }
  }

  it.each([[3, 2], [3, 4], [2, 8], [2, 16]])(`accepts color %s/depth %i (sync)`, async (color, depth) => {
    const argv = ["xc:red", "xc:blue", "+append", "-regard-warnings", "-define", `png:color-type=${color}`, "-define", `png:bit-depth=${depth}`, "png:-"];

    const result = runMagickCliSync(argv, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(Array.from(result.stdoutBytes!.subarray(24, 26))).toEqual([depth, color]);
  });

  for (const write of [false, true]) {
    it.each([[2, 8, "PNG24", 2], [3, 16, "PNG24", 2], ...["PNG24", "PNG32", "PNG48", "PNG64"].flatMap(coder => [8, 16].map(depth => [undefined, depth, coder, coder === "PNG32" || coder === "PNG64" ? 6 : 2] as const)), [undefined, 8, "PNG8", 3]] as const)(`accepts color %s/depth %i with %s (sync, write=${write})`, async (color, depth, coder, outputColor) => {
      const files = new Map<string, Uint8Array>();

      const argv = ["xc:red", "xc:blue", "+append", ...(color !== 3 ? ["-regard-warnings"] : []), ...(color === undefined ? [] : ["-define", `png:color-type=${color}`]), "-define", `png:bit-depth=${depth}`, ...(write ? ["-write", `${coder}:/out.png`, "null:"] : [`${coder}:/out.png`])];

      const result = runMagickCliSync(argv, files);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe(color === 3 ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n" : "");
      const output = files.get("/out.png")!;
      expect(Array.from(output.subarray(24, 26))).toEqual([depth, outputColor]);
      expect(Array.from(decodePngImage(output).data)).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
    });
  }
