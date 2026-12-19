import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";
import { runConvertCli } from "./index.js";

for (const retained of [false, true]) {
  for (const automatic of [false, true]) {
    it(`honors lossless WebP method (retained=${retained}, quality100=${automatic})`, async () => {
      const width = 80, height = 61, data = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
        data.set([x * 3, y * 4, x + y, x === 0 ? 0 : 255], (y * width + x) * 4);
      const png = encodeImage({ width, height, data, format: "raw", channels: 4, depth: "uchar", space: "srgb", hasAlpha: true, density: 72 }, { format: "png" }).data;
      const files = new Map([["/in.png", png]]), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/in.png", png);
      const sizes: number[] = [];
      for (const method of [0, 4, 6]) {
        const result = await runConvertCli(["/in.png", ...(automatic ? ["-quality", "100"] : ["-define", "webp:lossless=true"]),
          "-define", `webp:method=${method}`, "-define", "webp:exact=true", "-write", "/copy.webp", "/out.webp"],
        retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result, result.stderr).toMatchObject({ exitCode: 0 });
        const output = retained ? await readFuseFile(fs, "/out.webp") : files.get("/out.webp")!;
        const copy = retained ? await readFuseFile(fs, "/copy.webp") : files.get("/copy.webp")!;
        expect(copy).toEqual(output);
        expect(decodeImage(output).data).toEqual(data);
        sizes.push(output.length);
      }
      expect(sizes[2]).toBeLessThan(sizes[0]! / 2);
    });
  }
}
