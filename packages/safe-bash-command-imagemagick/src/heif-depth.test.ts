import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { runIdentifyCliSync } from "./index.js";

for (const depth of [8, 10, 12]) {

    it(`identifies ${depth}-bit HEIC precision (sync)`, async () => {
      const bytes = readFileSync(new URL(`./fixtures/image-ast/heif/depth${depth}.heic`, import.meta.url));
      const files = new Map([["/input.heic", bytes]]);

      for (const options of [[], ["-ping"], ["-ping", "-format", "%z"]]) {
        const formatted = options.includes("-format");
        const args = [...options, "/input.heic"];

        const result = runIdentifyCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        if (formatted) expect(result.stdout).toBe(String(depth));
        else expect(result.stdout).toContain(`/input.heic HEIC 64x64 64x64+0+0 ${depth}-bit sRGB`);
      }
    });

}
