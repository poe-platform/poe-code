import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

for (const retained of [false, true]) {
  it.each([
    { disposal: "Background", exact: true, coalesce: false, loop: 0 },
    { disposal: "Background", exact: true, coalesce: false, loop: 7 },
    { disposal: "Background", exact: false, coalesce: false, loop: 0 },
    { disposal: "Background", exact: true, coalesce: true, loop: 0 },
    { disposal: "None", exact: true, coalesce: false, loop: 0 },
    { disposal: "Previous", exact: true, coalesce: false, loop: 0 }
  ])(`preserves WebP disposal pixels: $disposal exact=$exact coalesce=$coalesce loop=$loop (retained=${retained})`, async ({ disposal, exact, coalesce, loop }) => {
    const files = new Map<string, Uint8Array>();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const args = ["-respect-parentheses",
      "(", "-size", "5x3", "-page", "5x3+0+0", "-delay", "0", "-dispose", "None", "xc:#204060", ")",
      "(", "-size", "2x1", "-page", "5x3+1+1", "-delay", "3x50", "-dispose", disposal, "xc:#d0206080", ")",
      "(", "-size", "1x2", "-page", "5x3+3+0", "-delay", "7x100", "-dispose", disposal, "xc:#40a0e0c0", ")",
      "(", "-size", "1x2", "-page", "5x3+3+0", "-delay", "11x100", "-dispose", "None", "xc:#40a0e0c0", ")",
      ...(coalesce ? ["-coalesce"] : []), "-loop", String(loop),
      "-define", "webp:lossless=true", "-define", `webp:exact=${exact}`, "-write", "WEBP:/copy.webp", "WEBP:/out.webp"];
    const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
    expect(result, result.stderr).toMatchObject({ exitCode: 0 });
    const pages = disposal === "Previous" ? 3 : 4;
    for (const path of ["/copy.webp", "/out.webp"]) {
      const bytes = retained ? await readFuseFile(filesystem, path) : files.get(path)!;
      expect(readImageMetadata(bytes)).toMatchObject({ width: 5, height: 3, pages, loop,
        delay: disposal === "Previous" ? [100, 60, 180] : [100, 60, 70, 110] });
      // Logical RGBA recorded with ImageMagick 7.1.2-35 and 7.1.2-38, decoded by libwebp.
      for (let page = 0; page < pages; page++) {
        const expected = Uint8Array.from(Array.from({ length: 15 }, (_, pixel) => {
          const x = pixel % 5, y = Math.floor(pixel / 5);
          if (page >= 1 && y === 1 && (x === 1 || x === 2)) {
            if (page === 1 || disposal === "None") return [120, 48, 96, 255];
            if (disposal === "Background") return exact ? [120, 48, 96, 0] : [0, 0, 0, 0];
          }
          if (page >= 2 && x === 3 && y < 2) {
            if (page === 2) return [56, 136, 192, 255];
            return disposal === "Background" ? [64, 160, 224, 192] : [62, 154, 216, 255];
          }
          return [32, 64, 96, 255];
        }).flat());
        expect(decodeImage(bytes, { page })).toMatchObject({ width: 5, height: 3, data: expected });
      }
    }
  });
}
