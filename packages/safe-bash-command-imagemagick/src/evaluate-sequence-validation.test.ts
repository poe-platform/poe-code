import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

  for (const count of [1, 3]) {
    it.each(["NotReal", "average", "Mean", "mEaN"])(`sync: validates %s with ${count} inputs before writing output`, async operation => {
      const files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      const paths: string[] = [];
      for (const pixel of [[36, 104, 172], [176, 76, 40], [64, 48, 32]].slice(0, count)) {
        const path = `/input${paths.length}.png`;
        const bytes = await sharp(Uint8Array.from(pixel), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
        files.set(path, bytes);
        await writeFuseFile(fs, path, bytes);
        paths.push(path);
      }
      const args = [...paths, "-evaluate-sequence", operation, "/out.png"];

      const result = runConvertCliSync(args, files);
      if (operation.toLowerCase() === "mean") {
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect([...output.data]).toEqual(count === 1 ? [36, 104, 172, 255] : [92, 76, 81, 255]);
      } else {
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("unrecognized evaluate operator");
        expect(files.has("/out.png")).toBe(false);
        await expect(readFuseFile(fs, "/out.png")).rejects.toMatchObject({ code: "ENOENT" });
      }
    });
  }
