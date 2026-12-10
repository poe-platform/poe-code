import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { runConvertCli, runMagickCliSync } from "./index.js";

for (const input of ["jpeg", "png"] as const) {
  const { data: fixture } = encodeImage({ width: 24, height: 16, data: new Uint8Array(24 * 16 * 4).fill(255), format: input, space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false, orientation: 6 }, { format: input });
  for (const mode of ["buffered", "retained", "sync"] as const) for (const output of ["jpeg", "png"] as const) {
    it.each(["keep", "strip", "orient-strip", "strip-orient", "thumbnail", "thumbnail-same", "resize"])(`EXIF operation=%s (${input}/${mode}/${output})`, async operation => {
      const orient = operation === "orient-strip" || operation === "strip-orient";
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      const files = new Map([["/input", fixture]]);
      await writeFuseFile(fs, "/input", fixture);
      const path = `/output.${output}`;
      const thumbnail = operation.startsWith("thumbnail");
      const keep = operation === "keep" || operation === "resize";
      const options = thumbnail ? ["-thumbnail", operation === "thumbnail-same" ? "100%" : "50%"] : operation === "resize" ? ["-resize", "50%"] : operation === "strip-orient" ? ["-strip", "-auto-orient"] : orient ? ["-auto-orient", "-strip"] : operation === "strip" ? ["-strip"] : [];
      const args = ["/input", ...options, path];
      expect(mode === "sync" ? runMagickCliSync(args, files) : await runConvertCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" })).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      const bytes = mode !== "retained" ? files.get(path)! : await readFuseFile(fs, path);
      // Inspect the encoded profile marker independently of the decoder's metadata handling.
      expect(new TextDecoder("latin1").decode(bytes).includes(output === "jpeg" ? "Exif\0\0" : "eXIf")).toBe(keep);
      const image = decodeImage(bytes);
      expect([image.width, image.height]).toEqual(orient ? [16, 24] : operation === "thumbnail" || operation === "resize" ? [12, 8] : [24, 16]);
      if (keep) expect(image.orientation).toBe(6);
      else if (output === "jpeg") expect(image.orientation).toBeUndefined();
      if (thumbnail && output === "png") expect(image.orientation).toBe(6);
    });
  }
}
