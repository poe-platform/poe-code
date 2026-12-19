import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";
import { runConvertCli } from "./index.js";

it("applies and removes WebP partition limit in buffered, retained and -write output", async () => {
  const width = 80, height = 61, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = (x * 13 + y * 7 + x * y % 37) % 256;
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
    for (const args of [[], ["-define", "webp:partition-limit=0"], ["-define", "webp:partition-limit=100"], ["-define", "webp:partition-limit=100", "+define", "webp:partition-limit"]]) {
      const result = await runConvertCli(["/in.png", "-quality", "45", ...args, "-write", "/copy.webp", "/out.webp"], retained ? { filesystem, cwd: "/" } : files);
      expect(result, result.stderr).toMatchObject({ exitCode: 0 });
      const output = retained ? await readFuseFile(filesystem, "/out.webp") : files.get("/out.webp")!;
      expect(retained ? await readFuseFile(filesystem, "/copy.webp") : files.get("/copy.webp")).toEqual(output);
      outputs.push(output);
    }
    expect(outputs[1]).not.toEqual(outputs[2]);
    expect(outputs[3]).toEqual(outputs[0]);
    if (retained) expect(outputs).toEqual(baseline);
    else baseline.push(...outputs);
  }
});

it.each(["-1", "101", "1.5", "no", ""])("rejects invalid WebP partition limit %s", async strength => {
  const result = await runConvertCli(["-size", "1x1", "xc:red", "-define", `webp:partition-limit=${strength}`, "/out.webp"], new Map());
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("webp:partition-limit must be an integer from 0 to 100");
});

it.each([
  ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"],
  ["-limit", "time", "0"]
])("retains resource admission with partition limit enabled: %j", async (...limits) => {
  const original = new Uint8Array([1, 2, 3]), files = new Map([["/out.webp", original]]);
  const result = await runConvertCli([...limits, "-size", "32x32", "xc:red", "-define", "webp:partition-limit=100", "/out.webp"], files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("resource limit");
  expect(files.get("/out.webp")).toEqual(original);
});

for (const limit of [0, 100]) {
  it(`propagates output budget failures at partition limit ${limit}`, async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const failure = new Error("output byte limit");
    await expect(runConvertCli(["-size", "32x32", "xc:red", "-quality", "45", "-define", `webp:partition-limit=${limit}`, "webp:-"], {
      filesystem, cwd: "/", stdout: { async write() { throw failure; } }
    })).resolves.toMatchObject({ exitCode: 1, stdout: "", stderr: "magick: output byte limit\n" });
  });
}
