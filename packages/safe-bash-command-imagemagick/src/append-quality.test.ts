import { expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from([10, 20, 30, 90, 110, 130])]);

  for (const join of [[], ["+append"], ["-append"], ["+smush", "0"], ["-smush", "0"]]) {
    it.each([false, true])(`sync ${join.join(" ")} preserves first-image JPEG quality (override: %s)`, async override => {
      const files = new Map([["/in.ppm", input]]);

      const argumentValues = createCommandArguments([
        "-respect-parentheses", "(", "/in.ppm", "-quality", "87", ")",
        ...(join.length ? ["(", "/in.ppm", "-quality", "40", ")", ...join] : []),
        ...(override ? ["-quality", "92"] : []),
        "-write", "/out.jpg", "-format", "%[quality]", "-write", "info:", "/final.jpg",
      ]);

      const result = runMagickCliSync(argumentValues.args, files);
      expect(result.stderr).toBe("");
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(override ? "92" : "87");
      for (const path of ["/out.jpg", "/final.jpg"]) {
        const jpeg = Buffer.from(files.get(path)!);
        const marker = jpeg.indexOf(Buffer.from([0xff, 0xdb]));
        expect(marker).toBeGreaterThan(0);
        // Native ImageMagick's first eight luminance quantizers, in JPEG file order.
        expect(jpeg.subarray(marker + 5, marker + 13).toString("hex")).toBe(override ? "0302020202020302" : "0403030403030404");
      }
    });
  }
