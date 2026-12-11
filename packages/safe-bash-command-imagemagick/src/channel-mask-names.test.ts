import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI separates mask channel names into eight zero bytes.

  for (const withMask of [false, true]) {
    it.each(["read-mask", "write-mask", "ReadMask", "WriteMask", "bogus"])(
      `sync: separates %s with mask=${withMask} without accepting unknown names`, async channel => {
        const keep = new TextEncoder().encode("KEEP");
        const mask = new Uint8Array([...new TextEncoder().encode("P5\n4 2\n255\n"), 0, 255, 0, 255, 255, 0, 255, 0]);
        const files = new Map([["/out", keep], ["/mask.pgm", mask]]);

        const args = ["-size", "4x2", "xc:#80402060", ...(withMask ? ["-write-mask", "/mask.pgm"] : []),
          "-channel", channel, "-separate", "+channel", "-depth", "8", "gray:/out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        const diagnostic = typeof result.stderr === "string" ? result.stderr : stderr;
        const output = files.get("/out")!;
        if (channel === "bogus") {
          expect(result.exitCode).toBe(1);
          expect(diagnostic).toContain("unrecognized channel type 'bogus'");
          expect(output).toEqual(keep);
        } else {
          expect(result.exitCode).toBe(0);
          expect(diagnostic).toBe("");
          expect(output).toEqual(new Uint8Array(8));
        }
      });
  }
