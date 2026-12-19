import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";
import { runConvertCli } from "./index.js";

it("applies and removes WebP filter type in buffered, retained and -write output", async () => {
  const width = 32, height = 32, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = 30 + x * 2 + (y % 16 < 8 ? 15 : 0);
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
    for (const args of [[], ["-define", "webp:filter-type=0"], ["-define", "webp:filter-type=1"], ["-define", "webp:filter-type=0", "+define", "webp:filter-type"]]) {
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

it.each(["-1", "2", "1.5", "no", ""])("rejects invalid WebP filter type %s", async type => {
  const result = await runConvertCli(["-size", "1x1", "xc:red", "-define", `webp:filter-type=${type}`, "/out.webp"], new Map());
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("webp:filter-type must be 0 or 1");
});

for (const type of [0, 1]) {
  it(`keeps memory and time admission for filter type ${type}`, async () => {
    for (const limit of [["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], ["-limit", "time", "0"]]) {
      const files = new Map<string, Uint8Array>();
      const result = await runConvertCli([...limit, "-size", "32x32", "xc:red", "-quality", "45", "-define", `webp:filter-type=${type}`, "/out.webp"], files);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("resource limit");
      expect(files.has("/out.webp")).toBe(false);
    }
  });

  it(`propagates output budget failures for filter type ${type}`, async () => {
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const failure = new Error("output byte limit");
    await expect(runConvertCli(["-size", "32x32", "xc:red", "-quality", "45", "-define", `webp:filter-type=${type}`, "webp:-"], {
      filesystem, cwd: "/", stdout: { async write() { throw failure; } }
    })).resolves.toMatchObject({ exitCode: 1, stderr: "magick: output byte limit\n" });
  });
}
