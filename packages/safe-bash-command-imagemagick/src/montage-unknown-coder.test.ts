import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMontageCliSync } from "./index.js";

  it.each(["bmp4", "unknownlab", "bmp"])(`sync: validates %s output for generated tiles`, async coder => {
    const args = ["xc:red", "xc:blue", "-tile", "2x1", "-geometry", "+0+0", `${coder}:-`];
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    let result;
    {
      result = runMontageCliSync(args, files);
    }
    if (coder === "bmp") {
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      const image = decodeImage(result.stdoutBytes!);
      expect([image.width, image.height]).toEqual([2, 1]);
      expect([...image.data]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
    } else {
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("no encode delegate for this image format");
      expect(result.stderr).toContain("XC");
      expect(result.stdoutBytes?.length ?? 0).toBe(0);
    }
    expect([...files.keys()]).toEqual([]);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  });
