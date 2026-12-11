import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import fixtures from "../../../tests/fixtures/media/webp-fixtures.json" with { type: "json" };
import { runMagickCliSync } from "./index.js";

for (const fixture of fixtures) {

    it.each([
      { args: ["identify", "-format", "%C|%[compression]", "/input.webp"], output: "Undefined|Undefined" },
      { args: ["identify", "-verbose", "/input.webp"], output: "  Compression: Undefined\n" },
      { args: ["/input.webp", "-format", "%C|%[compression]", "info:"], output: "Undefined|Undefined" },
      { args: ["/input.webp", "-compress", "None", "-format", "%C|%[compression]", "info:"], output: "None|None" },
      { args: ["-compress", "None", "/input.webp", "-format", "%C|%[compression]", "info:"], output: "None|None" }
    ])(`${fixture.name} WebP compression (sync): $args`, async ({ args, output }) => {
      const input = new Uint8Array(Buffer.from(fixture.webp, "base64"));
      const files = new Map([["/input.webp", input]]);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.webp", input);
      let result;
      {
        result = runMagickCliSync(args, files);
      }
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      if (args.includes("-verbose")) expect(result.stdout).toContain(output);
      else expect(result.stdout).toBe(output);
      expect(files.get("/input.webp")).toEqual(input);
      expect(await readFuseFile(fs, "/input.webp")).toEqual(input);
    });

}
