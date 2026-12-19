import { createHash } from "node:crypto";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";
import { runConvertCli } from "./index.js";

for (const retained of [false, true]) {
  it(`applies explicit quality to VP8L pixels for final output and -write (retained=${retained})`, async () => {
    const width = 80, height = 9, data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
      data.set([(x * 17 + y * 7) % 256, (x * 13 + y * 23) % 256, (x * 9 + y * 11) % 256, 255], (y * width + x) * 4);
    const png = encodeImage({ width, height, data, format: "raw", channels: 4, depth: "uchar", space: "srgb", hasAlpha: false, density: 72 }, { format: "png" }).data;
    const files = new Map([["/in.png", png]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.png", png);
    // Recorded decoded RGBA from cwebp 1.3.2 with ImageMagick's q/near_lossless settings.
    for (const [args, hash] of [
      [["-quality", "45"], "d2fda34df2fc34be3b5d1d320b9cb656465a249ddf7043f2191f811f016dbcac"],
      [["-quality", "75"], "4ecf4099179911fd39884a9faf35c5811c039e181a99c6f45d2d6fcf7349c785"],
      [["-quality", "100"], "934bfe701e6055efcbb8118bc59daf7d95a29bf767e9cea86b7ebb8690004142"],
      [[], "934bfe701e6055efcbb8118bc59daf7d95a29bf767e9cea86b7ebb8690004142"],
      [["-quality", "45", "-define", "webp:exact=true"], "934bfe701e6055efcbb8118bc59daf7d95a29bf767e9cea86b7ebb8690004142"]
    ] as const) {
      const result = await runConvertCli(["/in.png", ...args, "-define", "webp:lossless=true", "-write", "/copy.webp", "/out.webp"], retained ? { filesystem, cwd: "/" } : files);
      expect(result, result.stderr).toMatchObject({ exitCode: 0 });
      const output = retained ? await readFuseFile(filesystem, "/out.webp") : files.get("/out.webp")!;
      expect(retained ? await readFuseFile(filesystem, "/copy.webp") : files.get("/copy.webp")).toEqual(output);
      expect(new TextDecoder().decode(output.subarray(12, 16))).toBe("VP8L");
      expect(createHash("sha256").update(decodeImage(output).data).digest("hex")).toBe(hash);
    }
    const result = await runConvertCli(["/in.png", "-quality", "45", "-define", "webp:lossless=false", "/out.webp"], retained ? { filesystem, cwd: "/" } : files);
    expect(result, result.stderr).toMatchObject({ exitCode: 0 });
    const output = retained ? await readFuseFile(filesystem, "/out.webp") : files.get("/out.webp")!;
    expect(new TextDecoder().decode(output.subarray(12, 16))).toBe("VP8 ");
  });
}

it.each(["memory", "time"])("keeps %s admission for near-lossless WebP", async resource => {
  const files = new Map<string, Uint8Array>();
  const result = await runConvertCli(["-limit", resource, "0", "-size", "80x9", "xc:red", "-quality", "45", "-define", "webp:lossless=true", "/out.webp"], files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`${resource} resource limit exceeded`);
  expect(files.has("/out.webp")).toBe(false);
});
