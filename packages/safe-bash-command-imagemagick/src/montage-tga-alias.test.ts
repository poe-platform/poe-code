import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

  for (const format of ["tga", "icb", "vda", "vst", "ICB", "VDA", "VST"]) {
    for (const target of [`${format}:-`, `${format}:/sheet.bin`, `/sheet.${format}`]) {
      it(`writes TGA montage through sync to ${target}`, async () => {
        const files = new Map<string, Uint8Array>();
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const args = ["xc:red", "xc:lime", "xc:blue", "xc:white", "-tile", "2x2", "-geometry", "+0+0", target];
        const stdout: Uint8Array[] = [];

        const result = runMontageCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
        const bytes = path === "-"
          ? "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout)
          : files.get(path)!;
        // Native ImageMagick 7.1.2-35: truecolor, top-left origin, 24-bit BGR.
        expect([...bytes.subarray(0, 18)]).toEqual([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 24, 32]);
        expect([...bytes.subarray(18)]).toEqual([0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255]);
        expect([...decodeImage(bytes).data]).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
        if (path === "-") {
          expect(files.size).toBe(0);
          expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
        }
      });
    }
  }
