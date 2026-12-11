import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { encodeImage, decodeImage } from "@poe-code/image-ast";

import { runConvertCli, runConvertCliSync } from "./index.js";

// Native ImageMagick: magick -size 4x4 xc:red xc:blue +append -depth 8 in.sun
const rgb = Buffer.from(("ff0000".repeat(4) + "0000ff".repeat(4)).repeat(4), "hex");
const input = Buffer.concat([Buffer.from("59a66a9500000008000000040000001800000060000000030000000000000000", "hex"), rgb]);

const png = encodeImage(decodeImage(rgb, { raw: { width: 8, height: 4, channels: 3 } }), { format: "png" }).data;

for (const spelling of ["in.sun", "sun:in.sun", "in.png", "png:in.png"]) {
  const format = spelling.endsWith("png") ? "png" : "sun";
  const bytes = format === "png" ? png : input;

    it(`reads ${spelling} with native RGB samples (sync)`, async () => {
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, `/in.${format}`, bytes);
      const files = new Map<string, Uint8Array>([[`in.${format}`, bytes]]);
      const args = [spelling, "-depth", "8", "rgb:/out"];
      {
        const result = runConvertCliSync(args, files);
        expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        expect(Buffer.from(files.get("/out")!)).toEqual(rgb);
      }
      expect(await runConvertCli([spelling, "-format", "%n|%w|%h\\n", "info:"], { filesystem:filesystem, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout: "1|8|4\n", stderr: "" });
    });

}
