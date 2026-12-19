import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { runConvertCli } from "./index.js";

it("dithers WebP chroma deterministically in buffered, retained and -write output", async () => {
  const width = 80, height = 61;
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 37 + Math.floor(i / (width * 4)) * 17) % 256);
  const input = encodeImage({ width, height, data, format: "png" as const, channels: 4, depth: "uchar", space: "srgb", hasAlpha: false, density: 72 }, { format: "png" }).data;
  const files = new Map([["/in.png", input]]), filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.png", input);
  const outputs: Uint8Array[][] = [];
  for (const backend of [files, { filesystem, cwd: "/" }]) {
    const encoded: Uint8Array[] = [];
    for (const defines of [[], ["-define", "webp:preprocessing=0"], ["-define", "webp:preprocessing=2"], ["-define", "webp:preprocessing=2"], ["-define", "webp:preprocessing=2", "+define", "webp:preprocessing"]]) {
      const result = await runConvertCli(["/in.png", "-quality", "45", ...defines, "-write", "/copy.webp", "/out.webp"], backend);
      expect(result, result.stderr).toMatchObject({ exitCode: 0 });
      const output = backend === files ? files.get("/out.webp")! : await readFuseFile(filesystem, "/out.webp");
      expect(backend === files ? files.get("/copy.webp") : await readFuseFile(filesystem, "/copy.webp"), JSON.stringify({ retained: backend !== files, defines })).toEqual(output);
      const decoded = decodeImage(output);
      expect(decoded).toMatchObject({ width, height });
      expect(decoded.data.filter((_, i) => i % 4 === 3)).toEqual(new Uint8Array(width * height).fill(255));
      encoded.push(output);
    }
    expect(encoded[2]).not.toEqual(encoded[0]);
    const chroma = (bytes: Uint8Array) => {
      const pixels = decodeImage(bytes).data;
      return Array.from({ length: width * height }, (_, i) => pixels[i * 4]! - pixels[i * 4 + 2]!);
    };
    expect(chroma(encoded[2]!)).not.toEqual(chroma(encoded[0]!));
    expect(encoded[1]).toEqual(encoded[0]);
    expect(encoded[3]).toEqual(encoded[2]);
    expect(encoded[4]).toEqual(encoded[0]);
    outputs.push(encoded);
  }
  expect(outputs[1]).toEqual(outputs[0]);
});

it.each(["memory", "time"])("keeps %s admission for WebP preprocessing", async resource => {
  const files = new Map<string, Uint8Array>();
  const result = await runConvertCli(["-limit", resource, "0", "-size", "80x61", "xc:red", "-quality", "45", "-define", "webp:preprocessing=2", "/out.webp"], files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain(`${resource} resource limit exceeded`);
  expect(files.has("/out.webp")).toBe(false);
});

it.each(["-1", "8", "1.5", "no", ""])("rejects invalid WebP preprocessing %s", async value => {
  const result = await runConvertCli(["-size", "1x1", "xc:red", "-define", `webp:preprocessing=${value}`, "/out.webp"], new Map());
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("webp:preprocessing must be an integer from 0 to 7");
});

it("preserves the destination when the output budget rejects preprocessed WebP", async () => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const original = new Uint8Array([1, 2, 3]);
  await writeFuseFile(filesystem, "/out.webp", original);
  const input = { filesystem, cwd: "/", registerCleanup() {} };
  bindFileOutputBudget(input, () => ({ async write() { throw new Error("output allowance exceeded"); } }));
  const result = await runConvertCli(["-size", "32x32", "xc:red", "-define", "webp:preprocessing=2", "/out.webp"], input);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("output allowance exceeded");
  expect(await readFuseFile(filesystem, "/out.webp")).toEqual(original);
});

it("preserves cancellation during preprocessed WebP output", async () => {
  const filesystem = createMemoryFuseFileSystem(), controller = new AbortController();
  onTestFinished(() => filesystem.destroy());
  const reason = new Error("cancel WebP output");
  await expect(runConvertCli(["-size", "32x32", "xc:red", "-define", "webp:preprocessing=2", "webp:-"], {
    filesystem, cwd: "/", stdout: { async write() { controller.abort(reason); throw reason; } }
  }, undefined, controller.signal)).rejects.toBe(reason);
});
