import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";
import { runConvertCli } from "./index.js";

it("applies and removes WebP segments in buffered, retained and -write output", async () => {
  const width = 64, height = 31, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = 128 + ((x + y) % 2 ? 1 : -1) * [5, 30, 55, 90][x >> 4]!;
    data.set([value, value, value, 255], (y * width + x) * 4);
  }
  const image = { width, height, data, format: "png" as const, channels: 4 as const, depth: "uchar" as const, space: "srgb" as const, hasAlpha: false, density: 72 };
  const input = encodeImage(image, { format: "png" }).data;
  const files = new Map([["/in.png", input]]), filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.png", input);
  const baseline: Uint8Array[] = [];
  for (const retained of [false, true]) {
    const outputs: Uint8Array[] = [];
    for (const args of [[], ["-define", "webp:segments=1"], ["-define", "webp:segments=4"], ["-define", "webp:segments=1", "+define", "webp:segments"]]) {
      const result = await runConvertCli(["/in.png", "-quality", "45", ...args, "-write", "/copy.webp", "/out.webp"], retained ? { filesystem, cwd: "/" } : files);
      expect(result, result.stderr).toMatchObject({ exitCode: 0 });
      const output = retained ? await readFuseFile(filesystem, "/out.webp") : files.get("/out.webp")!;
      expect(retained ? await readFuseFile(filesystem, "/copy.webp") : files.get("/copy.webp")).toEqual(output);
      outputs.push(output);
    }
    expect(outputs[1]).not.toEqual(outputs[2]);
    expect(outputs[3]).toEqual(outputs[0]);
    const reset = await runConvertCli(["/in.png", "-quality", "45", "-define", "webp:segments=1", "-write", "/one.webp", "+define", "webp:segments", "/out.webp"], retained ? { filesystem, cwd: "/" } : files);
    expect(reset, reset.stderr).toMatchObject({ exitCode: 0 });
    expect(retained ? await readFuseFile(filesystem, "/one.webp") : files.get("/one.webp")).toEqual(outputs[1]);
    expect(retained ? await readFuseFile(filesystem, "/out.webp") : files.get("/out.webp")).toEqual(outputs[0]);
    if (retained) expect(outputs).toEqual(baseline);
    else baseline.push(...outputs);
  }
});

it.each(["0", "5", "1.5", "no", ""])("rejects invalid WebP segments %s", async strength => {
  const result = await runConvertCli(["-size", "1x1", "xc:red", "-define", `webp:segments=${strength}`, "/out.webp"], new Map());
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("webp:segments must be an integer from 1 to 4");
});

it.each([
  ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"],
  ["-limit", "time", "0"]
])("retains resource admission with segments enabled: %j", async (...limits) => {
  const original = new Uint8Array([1, 2, 3]), files = new Map([["/out.webp", original]]);
  const result = await runConvertCli([...limits, "-size", "32x32", "xc:red", "-define", "webp:segments=4", "/out.webp"], files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("resource limit");
  expect(files.get("/out.webp")).toEqual(original);
});

it.each([1, 4])("propagates output budget failures with %s segments", async segments => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const failure = new Error("output byte limit");
  await expect(runConvertCli(["-size", "32x32", "xc:red", "-quality", "45", "-define", `webp:segments=${segments}`, "webp:-"], {
    filesystem, cwd: "/", stdout: { async write() { throw failure; } }
  })).resolves.toMatchObject({ exitCode: 1, stdout: "", stderr: "magick: output byte limit\n" });
});
