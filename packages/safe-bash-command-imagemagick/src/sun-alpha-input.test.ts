import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Recorded with @imagemagick/magick-wasm 0.0.47, explicit SUN/RAS -> depth 8 RGBA.
const input = Buffer.from("59a66a95000000030000000200000020000000180000000300000000000000000012345601789abc7fdef01280010203fe456789ffabcdef", "hex");
const expected = Buffer.from("12345600789abc01def0127f01020380456789feabcdefff", "hex");
for (const spelling of ["input.sun", "sun:input.sun", "input.ras", "ras:input.ras", "RAS:input.ras", "sun:input.ras", "ras:input.sun"]) {
  const format = (spelling.toLowerCase().startsWith("ras:") || spelling === "input.ras") ? "RAS" : "SUN";
  it(`converts and identifies ${spelling} with alpha in buffered input`, () => {
    const files = new Map([["input.sun", input], ["input.ras", input]]);
    expect(runIdentifyCliSync(["-format", "%m %w %h;", spelling], files)).toMatchObject({ exitCode: 0, stdout: `${format} 3 2;`, stderr: "" });
    expect(runConvertCliSync([spelling, "-format", "%m %w %h;", "info:"], files)).toMatchObject({ exitCode: 0, stdout: `${format} 3 2;`, stderr: "" });
    expect(runConvertCliSync([spelling, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(decodeImage(files.get("out.png")!).data)).toEqual(expected);
  });
  it(`converts and identifies ${spelling} with alpha in MemoryFuse`, async () => {
    const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.sun", input); await writeFuseFile(filesystem, "/input.ras", input);
    const retained = { filesystem, cwd: "/" };
    expect(await runIdentifyCli(["-format", "%m %w %h;", spelling], retained)).toMatchObject({ exitCode: 0, stdout: `${format} 3 2;`, stderr: "" });
    expect(await runConvertCli([spelling, "-format", "%m %w %h;", "info:"], retained)).toMatchObject({ exitCode: 0, stdout: `${format} 3 2;`, stderr: "" });
    expect(await runConvertCli([spelling, "-depth", "8", "/out.png"], retained)).toMatchObject({ exitCode: 0, stderr: "" });
    expect(Buffer.from(decodeImage(await readFuseFile(filesystem, "/out.png")).data)).toEqual(expected);
  });
}

it("keeps opaque 17x11 RGB and ARGB rasters readable by either suffix", async () => {
  const filesystem = createMemoryFuseFileSystem(); onTestFinished(() => filesystem.destroy());
  for (const channels of [3, 4]) {
    const width = 17, height = 11, stride = Math.ceil(width * channels / 2) * 2;
    const bytes = Buffer.alloc(32 + stride * height, 0xab); input.copy(bytes, 0, 0, 32);
    bytes.writeUInt32BE(width, 4); bytes.writeUInt32BE(height, 8); bytes.writeUInt32BE(channels * 8, 12); bytes.writeUInt32BE(stride * height, 16);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      bytes.set(channels === 3 ? [18, 52, 86] : [255, 18, 52, 86], 32 + y * stride + x * channels);
    }
    for (const suffix of ["sun", "ras"]) {
      const path = `input.${suffix}`, files = new Map([[path, bytes]]);
      expect(runConvertCliSync([path, "-depth", "8", "out.png"], files)).toMatchObject({ exitCode: 0, stderr: "" });
      expect(Buffer.from(decodeImage(files.get("out.png")!).data)).toEqual(Buffer.from("123456ff".repeat(width * height), "hex"));
      await writeFuseFile(filesystem, `/${path}`, bytes);
      expect(await runConvertCli([path, "-depth", "8", "/out.png"], { filesystem, cwd: "/" })).toMatchObject({ exitCode: 0, stderr: "" });
      expect(Buffer.from(decodeImage(await readFuseFile(filesystem, "/out.png")).data)).toEqual(Buffer.from("123456ff".repeat(width * height), "hex"));
    }
  }
});
