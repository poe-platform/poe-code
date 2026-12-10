import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";

import { onTestFinished, expect, it } from "vitest";
import { runConvertCli, runConvertCliSync, runMontageCli } from "./index.js";

for (const mode of ["sync", "buffered", "retained", "montage", "montage-retained"] as const) {
  for (const operation of [["-annotate", "+20+50", "Hello"], ["-draw", "text 20,50 'Hello'"], ["-annotate", "30x30+60+80", "Hello"], ["-gravity", "center", "-annotate", "+10+5", "Hello"]]) {
    it(`${mode}: density scales glyphs but preserves pixel coordinates for ${operation.join(" ")}`, async () => {
      const render = async (density: number, pointsize: number) => {
        const args = ["-size", "300x120", "xc:white", "-fill", "black", "-density", String(density), "-pointsize", String(pointsize), ...operation, ...(mode.startsWith("montage") ? ["-geometry", "+0+0", "-tile", "1x1"] : []), "out.png"];
        const files = new Map<string, Uint8Array>();
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const result = mode === "sync" ? runConvertCliSync(args, files)
          : await (mode.startsWith("montage") ? runMontageCli : runConvertCli)(args, mode.endsWith("retained") ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        return decodeImage(mode.endsWith("retained") ? await readFuseFile(fs, "/out.png") : files.get("out.png")!).data;
      };
      const expected = await render(72, 48);
      expect(expected.some((value, index) => index % 4 === 0 && value < 128)).toBe(true);
      expect(await render(144, 24)).toEqual(expected);
    });
  }
}
