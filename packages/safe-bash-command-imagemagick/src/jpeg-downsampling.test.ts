import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli } from "./index.js";

it.each([false, true])("matches native 2x2 JPEG pixels, retained=%s", async (retained) => {
  const width = 63, height = 47, rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    rgb.set([(x * 29 + y * 17) % 256, (x * 13 + y * 31) % 256, (x * 47 + y * 7) % 256], (y * width + x) * 3);
  }
  const input = Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), rgb]);
  const files = new Map<string, Uint8Array>([["in.ppm", input]]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.ppm", input);
  const result = await runConvertCli(["in.ppm", "-quality", "75", "-write", "default.jpg", "-sampling-factor", "2x2", "out.jpg"],
    retained ? { filesystem: fs, cwd: "/" } : files);
  expect(result.exitCode, result.stderr).toBe(0);
  for (const path of ["default.jpg", "out.jpg"]) {
    const bytes = retained ? await readFuseFile(fs, `/${path}`) : files.get(path)!;
    // ImageMagick 7.1.2-37 Q8, decoded by Sharp 0.34.5.
    expect(createHash("sha256").update(decodeImage(bytes).data).digest("hex"))
      .toBe("04855329fdb099ee1f129c9769140e6fe04076cc0ef2938c9d0ec7c78fd79153");
  }
});
