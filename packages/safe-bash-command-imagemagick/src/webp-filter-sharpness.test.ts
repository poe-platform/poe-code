import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { runConvertCli } from "./index.js";

it("selects WebP sharpness in buffered and retained output and restores it with +define", async () => {
  const width = 80, height = 61, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = 30 + x * 2 + (y % 16 < 8 ? 15 : 0);
    data.set([value, value, value, (x * 7 + y * 11) % 256], (y * width + x) * 4);
  }
  const input = encodeImage({ width, height, data, format: "png" as const, channels: 4, depth: "uchar", space: "srgb", hasAlpha: true, density: 72 }, { format: "png" }).data;
  const files = new Map([["/in.png", input]]), filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.png", input);
  const outputs: Uint8Array[][] = [];
  for (const backend of [files, { filesystem, cwd: "/" }]) {
    const encoded: Uint8Array[] = [];
    for (const defines of [[], ["-define", "webp:filter-sharpness=7"], ["-define", "webp:filter-sharpness=0"], ["-define", "webp:filter-sharpness=7", "+define", "webp:filter-sharpness"]]) {
      const result = await runConvertCli(["/in.png", "-quality", "45", ...defines, "-write", "/copy.webp", "/out.webp"], backend);
      expect(result, result.stderr).toMatchObject({ exitCode: 0 });
      const output = backend === files ? files.get("/out.webp")! : await readFuseFile(filesystem, "/out.webp");
      expect(backend === files ? files.get("/copy.webp") : await readFuseFile(filesystem, "/copy.webp")).toEqual(output);
      encoded.push(output);
    }
    expect(encoded[1]).not.toEqual(encoded[0]);
    expect(decodeImage(encoded[1]!).data).not.toEqual(decodeImage(encoded[0]!).data);
    expect(encoded[2]).toEqual(encoded[0]);
    expect(encoded[3]).toEqual(encoded[0]);
    outputs.push(encoded);
  }
  expect(outputs[1]).toEqual(outputs[0]);
});

it.each(["memory", "time"])("keeps %s admission for WebP filter sharpness", async resource => {
  const files = new Map<string, Uint8Array>();
  const result = await runConvertCli(["-limit", resource, "0", "-size", "80x61", "xc:red", "-quality", "45", "-define", "webp:filter-sharpness=7", "/out.webp"], files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`${resource} resource limit exceeded`);
  expect(files.has("/out.webp")).toBe(false);
});

it.each(["-1", "8", "1.5", "bad", ""])("rejects invalid webp:filter-sharpness=%s", async sharpness => {
  const files = new Map<string, Uint8Array>();
  const result = await runConvertCli(["xc:red", "-define", `webp:filter-sharpness=${sharpness}`, "/out.webp"], files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("webp:filter-sharpness must be an integer from 0 to 7");
  expect(files.has("/out.webp")).toBe(false);
});

it("preserves the destination when the retained WebP output budget rejects it", async () => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const original = new Uint8Array([1, 2, 3]);
  await writeFuseFile(filesystem, "/out.webp", original);
  const input = { filesystem, cwd: "/", registerCleanup() {} };
  bindFileOutputBudget(input, () => ({ async write() { throw new Error("output allowance exceeded"); } }));
  const result = await runConvertCli(["-size", "32x32", "xc:red", "-define", "webp:filter-sharpness=7", "/out.webp"], input);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("output allowance exceeded");
  expect(await readFuseFile(filesystem, "/out.webp")).toEqual(original);
});
