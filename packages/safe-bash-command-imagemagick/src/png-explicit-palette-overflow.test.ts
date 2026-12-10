import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";

import { runConvertCli, runConvertCliSync } from "./index.js";

const image = decodeImage(readFileSync(new URL("../../image-ast/src/fixtures/palette-8-tRNS.png", import.meta.url)));
const data = new Uint8Array(image.data.length + 4);
data.set([1, 2, 3, 255]);
data.set(image.data.map((value, i) => i % 4 === 3 ? 255 : value), 4);
const opaqueSource = encodeImage({ ...image, width: 257, data }, { format: "png", pngCoder: "png24" }).data;

const alphaData = Uint8Array.from({ length: 257 * 4 }, (_, i) =>
  [Math.floor(i / 8), 42, 123, Math.floor(i / 4) % 2 ? 128 : 0][i % 4]!);
const alphaSource = encodeImage({ ...image, width: 257, data: alphaData, hasAlpha: true, channels: 4 }, { format: "png", pngCoder: "png32" }).data;

for (const source of [opaqueSource, alphaSource])
for (const mode of ["async", "sync", "retained"] as const) {
  it.each([false, true])(`rejects indexed overflow without modifying files, ${mode}, alpha=${source === alphaSource}, existing=%s`, async existing => {
    const sentinel = new TextEncoder().encode("existing destination");
    const files = new Map([["/input.png", source]]);
    if (existing) files.set("/output.png", sentinel);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["/input.png", "-define", "png:color-type=3", "/output.png"];
    const result = mode === "sync" ? runConvertCliSync(args, files)
      : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Cannot write PNG8 or color-type 3; colormap is NULL");
    if (mode === "retained") {
      expect(await readFuseFile(fs, "/input.png")).toEqual(source);
      if (existing) expect(await readFuseFile(fs, "/output.png")).toEqual(sentinel);
      else await expect(readFuseFile(fs, "/output.png")).rejects.toThrow();
    } else {
      expect(files.get("/input.png")).toEqual(source);
      expect(files.get("/output.png")).toEqual(existing ? sentinel : undefined);
    }
  });

  it.each([false, true])(`allows explicit palette reduction, ${mode}, alpha=${source === alphaSource}, png8=%s`, async png8 => {
    const files = new Map([["/input.png", source]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", source);
    const args = ["/input.png", ...(png8 ? [] : ["-colors", "256", "-define", "png:color-type=3"]), png8 ? "PNG8:-" : "png:-"];
    const result = mode === "sync" ? runConvertCliSync(args, files)
      : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdoutBytes![25]).toBe(3);
    const output = decodeImage(result.stdoutBytes!);
    expect([output.width, output.height]).toEqual([257, 1]);
    expect(output.pngPalette!.bytes.length).toBeLessThanOrEqual(768);
    if (!png8 && source === opaqueSource) {
      const reduced = runConvertCliSync(["/input.png", "-colors", "256", "PNG24:-"], files);
      expect(reduced.exitCode).toBe(0);
      expect(output.data).toEqual(decodeImage(reduced.stdoutBytes!).data);
    }
  });
}

for (const mode of ["async", "sync", "retained"] as const) {
  it.each(["alpha off", "256 RGBA", "ordinary PNG"])(`preserves alpha admission controls, ${mode}, %s`, async control => {
    const input = control === "256 RGBA"
      ? encodeImage({ ...image, data: alphaData.slice(0, 256 * 4), hasAlpha: true, channels: 4 }, { format: "png", pngCoder: "png32" }).data
      : alphaSource;
    const files = new Map([["/input.png", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", input);
    const args = ["/input.png", ...(control === "alpha off" ? ["-alpha", "off"] : []),
      ...(control === "ordinary PNG" ? [] : ["-define", "png:color-type=3"]), "png:-"];
    const result = mode === "sync" ? runConvertCliSync(args, files)
      : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const expected = decodeImage(input).data;
    if (control !== "ordinary PNG") {
      for (let i = 3; i < expected.length; i += 4) expected[i] = 255;
      expect(result.stdoutBytes![25]).toBe(3);
    }
    expect(decodeImage(result.stdoutBytes!).data).toEqual(expected);
  });
}
