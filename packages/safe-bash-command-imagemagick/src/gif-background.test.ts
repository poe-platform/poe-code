import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCli } from "./index.js";

for (const retained of [false, true]) {
  for (const operation of ["-extent", "-splice"]) {
    it.each([false, true])(`uses GIF background for ${operation} (retained=${retained}, explicit=%s)`, async explicit => {
      const data = Uint8Array.from([10, 20, 30, 40, 50, 60].flatMap(value => [value, value, value, 255]));
      const input = await sharp(data, { raw: { width: 3, height: 2, channels: 4 } }).gif().toBuffer();
      const paletteSize = 1 << ((input[10]! & 7) + 1);
      const index = Array.from({ length: paletteSize }, (_, i) => i).find(i => input[13 + i * 3] === 40)!;
      expect(index).toBeDefined();
      input[11] = index;
      const files = new Map([["/in.gif", input]]), filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/in.gif", input);
      const result = await runMagickCli(["/in.gif", ...(explicit ? ["-background", "#505050"] : []), "+repage", operation, operation === "-extent" ? "5x3" : "1x1+0+0", "/out.png"], retained ? { filesystem:filesystem, cwd: "/" } : files);
      expect(result).toMatchObject({ exitCode: 0 });
      const image = decodeImage(retained ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!);
      const fill = explicit ? 80 : 40;
      const expected = operation === "-extent" ? [10, 20, 30, fill, fill, 40, 50, 60, fill, fill, fill, fill, fill, fill, fill] : [fill, fill, fill, fill, fill, 10, 20, 30, fill, 40, 50, 60];
      expect(Array.from(image.data)).toEqual(expected.flatMap(value => [value, value, value, 255]));
    });
  }
}

// ImageMagick-generated GIF with its background index equal to its transparent index.
const transparentGif = Buffer.from("R0lGODlhUAA8APEAAAAAAP8AAAAA/wAAACH5BAEAAAAALAAAAABQADwAAAK7hI+py+0Po5y02ouz3rz7D4biSJbmiabqKgbuC8cye8n2TVv3DucVD/RRgDzhhLgzSpA4JYRpcz6hMemDWrU2sD2G4AsOi8dkcI3rapTX7PAZrW7LyW9ufI7/1rH3/HxP1efXBgglOLhWyHSISKeDFsDYKKaIJDlp9gjnhZko1enpBFpmNeooakr5meq2yqrn+lr6CotKO3sby4orq5vKu+trCvwrPEo8bAyKfKzl/AwdLT1NXW19jZ1dAAA7", "base64");

for (const retained of [false, true]) {
  it.each([
    ["-rotate", "30"], ["-shear", "20"], ["-gravity", "center", "-extent", "100x100"],
    ["-splice", "10x10"], ["-wave", "5x30"], ["-flatten"], ["-layers", "merge"]
  ])(`preserves transparent GIF background (retained=${retained}) %s %s`, async (...operation) => {
    for (const background of [undefined, "none", "red"]) {
      const files = new Map([["/in.gif", transparentGif]]), filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/in.gif", transparentGif);
      const result = await runMagickCli([
        "/in.gif", ...(background ? ["-background", background] : []), ...operation, "-write", "/out.gif", "-format", "%[pixel:p{0,0}]", "info:"
      ], retained ? { filesystem:filesystem, cwd: "/" } : files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      const output = retained ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
      expect(result.stdout).toBe(background === "red" ? "srgba(255,0,0,1)" : "srgba(0,0,0,0)");
      // GIF quantization may change the hidden RGB of fully transparent pixels.
      expect(decodeImage(output).data[3]).toBe(background === "red" ? 255 : 0);
    }
  });
}
