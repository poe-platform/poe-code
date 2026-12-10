import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";

import { onTestFinished, expect, it } from "vitest";
import { runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["sync", "buffered", "retained"] as const) {
  it.each(["center", "south"])(`${mode}: accepts bare annotation geometry with %s gravity`, async gravity => {
    const images = [];
    for (const geometry of ["+0+0", "0x0", "0", "0,0"]) {
      const args = ["-size", "200x100", "xc:white", "-fill", "black", "-pointsize", "24", "-gravity", gravity, "-annotate", geometry, "Hello", "out.png"];
      const files = new Map<string, Uint8Array>(), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      const result = mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
      expect(result, geometry).toMatchObject({ exitCode: 0, stderr: "" });
      const image = decodeImage(mode === "retained" ? await readFuseFile(fs, "/out.png") : files.get("out.png")!);
      expect([image.width, image.height]).toEqual([200, 100]);
      expect(image.data.some((value, index) => index % 4 !== 3 && value < 255)).toBe(true);
      images.push(image);
    }
    for (const image of images.slice(1)) expect(image).toEqual(images[0]);
  });
}
