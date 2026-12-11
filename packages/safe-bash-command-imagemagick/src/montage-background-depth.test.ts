import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI PPM pixels, in big-endian sample order.

  for (const source of ["generator", "file"] as const) {
    it.each([
      { background: "#253648597b8c", alpha: "0000", depth: "16", hex: "253648597b8c" },
      { background: "#253648597b8c", alpha: "7654", depth: "16", hex: "1c6d4ee089f6" },
      { background: "black", alpha: "7654", depth: "16", hex: "086a27f84786" },
      { background: "#253648597b8c", alpha: "ffff", depth: "16", hex: "123456789abc" },
      { background: "#253648597b8c", alpha: "7654", depth: "8", hex: "1c4f89" }
    ])(`sync ${source}: composites alpha $alpha over $background at depth $depth`, async ({ background, alpha, depth, hex }) => {
      const args = ["-geometry", source === "generator" ? "1x1+0+0" : "+0+0", "-tile", "x1", "-background", background,
        source === "generator" ? `xc:#123456789abc${alpha}` : "/tile.pam", "-depth", depth, "ppm:-"];

      const files = new Map<string, Uint8Array>();
      if (source === "file") {
        const tile = Buffer.concat([
          Buffer.from("P7\nWIDTH 1\nHEIGHT 1\nDEPTH 4\nMAXVAL 65535\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
          Buffer.from(`123456789abc${alpha}`, "hex")
        ]);
        files.set("/tile.pam", tile);

      }
      let output: Uint8Array;
      {
        const result = runMontageCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        output = result.stdoutBytes!;
      }
      expect(Buffer.from(output)).toEqual(Buffer.concat([
        Buffer.from(`P6\n1 1\n${depth === "16" ? "65535" : "255"}\n`), Buffer.from(hex, "hex")
      ]));
    });
  }
