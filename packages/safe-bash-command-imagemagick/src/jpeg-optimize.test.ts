import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCli } from "./index.js";

const width = 128, height = 96;
const data = new Uint8Array(width * height * 4);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  data.set([(x * 17 + y * 7) % 256, (x * 13 + y * 23) % 256, (x * 9 + y * 11) % 256, 255], (y * width + x) * 4);
}
const png = encodeImage({ width, height, data, format: "raw", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;

function tableSize(bytes: Uint8Array) {
  let size = 0;
  for (let i = 2; i < bytes.length;) {
    const marker = bytes[i + 1]!;
    const length = bytes[i + 2]! * 256 + bytes[i + 3]!;
    if (marker === 0xc4) size += length - 2;
    if (marker === 0xda) break;
    i += length + 2;
  }
  return size;
}

for (const restart of [0, 2]) for (const retained of [false, true]) for (const progressive of [false, true]) {
  it(`optimizes Huffman tables without changing pixels, restart=${restart}, retained=${retained}, progressive=${progressive}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["grid.png", png]]);
    await writeFuseFile(fs, "/grid.png", png);
    const result = await runConvertCli(["grid.png", "-write", "default.jpg", "-interlace", progressive ? "Plane" : "None", "-define", `jpeg:restart-interval=${restart}`, "-define", "jpeg:optimize-coding=true", "-write", "optimized.jpg", "-define", "jpeg:optimize-coding=false", "-write", "standard.jpg", "-define", "jpeg:optimize-coding=true", "+define", "jpeg:optimize-coding", "reset.jpg"], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode, result.stderr).toBe(0);
    const [optimized, standard, reset] = await Promise.all(["optimized.jpg", "standard.jpg", "reset.jpg"].map(path => retained ? readFuseFile(fs, `/${path}`) : files.get(path)!));
    expect(tableSize(standard!)).toBe(416);
    expect(tableSize(optimized!)).toBeLessThan(416);
    expect(optimized!.length).toBeLessThan(standard!.length);
    expect(decodeImage(optimized!).data).toEqual(decodeImage(standard!).data);
    expect(tableSize(reset!)).toBe(tableSize(optimized!));
    expect(decodeImage(reset!).data).toEqual(decodeImage(optimized!).data);
    const automatic = retained ? await readFuseFile(fs, "/default.jpg") : files.get("default.jpg")!;
    expect(tableSize(automatic)).toBeLessThan(416);
    expect(decodeImage(automatic).data).toEqual(decodeImage(standard!).data);
  });
}

for (const retained of [false, true]) {
  it(`matches the recorded ramp Huffman sizes for direct output and -write, retained=${retained}`, async () => {
    // ImageMagick 7.1.2-37 Q8: quality 90, 80x61 RGB ramp, DHT payloads 94/94/416.
    const width = 80, height = 61, data = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      data.set([x * 255 / 79, y * 255 / 60, (x / 79 + y / 60) * 127.5, 255], (y * width + x) * 4);
    }
    const ramp = encodeImage({ width, height, data, format: "raw", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["ramp.png", ramp]]);
    await writeFuseFile(fs, "/ramp.png", ramp);
    const input = retained ? { filesystem: fs, cwd: "/" } : files;
    const result = await runConvertCli(["ramp.png", "-quality", "90", "-write", "default-write.jpg", "default.jpg"], input);
    expect(result.exitCode, result.stderr).toBe(0);
    const overrides = await runConvertCli(["ramp.png", "-quality", "90", "-define", "jpeg:optimize-coding=true", "-write", "optimized.jpg", "-define", "jpeg:optimize-coding=false", "standard.jpg"], input);
    expect(overrides.exitCode, overrides.stderr).toBe(0);
    const outputs = await Promise.all(["default-write.jpg", "default.jpg", "optimized.jpg", "standard.jpg"].map(path => retained ? readFuseFile(fs, `/${path}`) : files.get(path)!));
    expect(outputs.map(tableSize)).toEqual([94, 94, 94, 416]);
    const standard = decodeImage(outputs[3]!).data;
    for (const output of outputs.slice(0, 3)) expect(decodeImage(output).data).toEqual(standard);

    const arithmetic = await runConvertCli(["ramp.png", "-quality", "90", "-define", "jpeg:arithmetic-coding=true", "arithmetic.jpg"], input);
    expect(arithmetic.exitCode, arithmetic.stderr).toBe(0);
    expect(tableSize(retained ? await readFuseFile(fs, "/arithmetic.jpg") : files.get("arithmetic.jpg")!)).toBe(0);
  });

  it(`falls back with no spare memory and restores the default after +define, retained=${retained}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["grid.png", png]]);
    await writeFuseFile(fs, "/grid.png", png);
    const result = await runConvertCli([
      "-limit", "memory", String(width * height * 32), "grid.png", "-write", "default-write.jpg",
      "-define", "jpeg:optimize-coding=true", "-write", "optimized.jpg",
      "+define", "jpeg:optimize-coding", "default.jpg"
    ], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode, result.stderr).toBe(0);
    const [written, optimized, reset] = await Promise.all(["default-write.jpg", "optimized.jpg", "default.jpg"].map(path => retained ? readFuseFile(fs, `/${path}`) : files.get(path)!));
    expect(tableSize(written!)).toBe(416);
    expect(tableSize(reset!)).toBe(416);
    expect(tableSize(optimized!)).toBeLessThan(416);
    expect(decodeImage(written!).data).toEqual(decodeImage(optimized!).data);
    expect(decodeImage(reset!).data).toEqual(decodeImage(optimized!).data);
  });
}

it("uses standard tables when the pixel cache spills under a zero memory limit", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/grid.png", png);
  const result = await runConvertCli(["-limit", "memory", "0", "grid.png", "out.jpg"], { filesystem: fs, cwd: "/" });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(tableSize(await readFuseFile(fs, "/out.jpg"))).toBe(416);
});

it("optimizes a normal-sized image by default", async () => {
  const files = new Map<string, Uint8Array>();
  const result = await runConvertCli(["-size", "320x240", "gradient:red-blue", "-quality", "90", "-write", "default.jpg", "-define", "jpeg:optimize-coding=false", "standard.jpg"], files);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(tableSize(files.get("default.jpg")!)).toBeLessThan(416);
  expect(tableSize(files.get("standard.jpg")!)).toBe(416);
  expect(decodeImage(files.get("default.jpg")!).data).toEqual(decodeImage(files.get("standard.jpg")!).data);
});
