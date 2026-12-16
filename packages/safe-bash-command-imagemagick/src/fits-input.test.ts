import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runConvertCli, runConvertCliSync, runMagickCli, runMagickCliSync } from "./index.js";

function fits(overrides: string[] = [], pixels = [0, 64, 255, 128, 32, 16]) {
  const cards = ["SIMPLE  =                    T", "BITPIX  =                    8", "NAXIS   =                    2", "NAXIS1  =                    3", "NAXIS2  =                    2", ...overrides, "END"];
  const bytes = new Uint8Array(5760);
  bytes.set(new TextEncoder().encode(cards.map(card => card.padEnd(80)).join("").padEnd(2880)));
  bytes.set(pixels, 2880);
  return bytes;
}

it.each(["buffered", "retained", "sync"] as const)("decodes unsigned FITS primary rows through %s convert", async mode => {
  const bytes = fits(), files = new Map([["known.fits", bytes]]), filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/known.fits", bytes);
  const args = ["known.fits", "-depth", "8", "gray:plane.raw"];
  const result = mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const output = mode === "retained" ? await readFuseFile(filesystem, "/plane.raw") : files.get("plane.raw");
  expect(output).toEqual(new Uint8Array([128, 32, 16, 0, 64, 255]));
});

it.each([
  ["truncated pixels", fits().slice(0, 2885)],
  ["unsupported depth", fits(["BITPIX  =                   24"])],
  ["invalid dimensions", fits(["NAXIS1  =                   -3"])],
  ["invalid scaling", fits(["BSCALE  =                  NaN"])],
] as const)("rejects %s without replacing output", async (_name, bytes) => {
  const existing = new Uint8Array([42]), files = new Map([["known.fits", bytes], ["out.png", existing]]);
  expect((await runConvertCli(["known.fits", "out.png"], files)).exitCode).toBe(1);
  expect(files.get("out.png")).toEqual(existing);
});

it("reads padded multi-block FITS metadata and enforces pixel limits", async () => {
  const { decodeImage, readImageMetadata, readImageMetadataFromSource } = await import("@poe-code/image-ast/portable");
  const bytes = new Uint8Array(8640);
  const cards = ["SIMPLE  =                    T", "BITPIX  =                    8 / unsigned bytes", "NAXIS   =                    2", "NAXIS1  =                    3", "NAXIS2  =                    2", ...Array<string>(32).fill("COMMENT padding"), "END"];
  bytes.set(new TextEncoder().encode(cards.map(card => card.padEnd(80)).join("").padEnd(5760)));
  bytes.set([0, 64, 255, 128, 32, 16], 5760);
  const source = { size: bytes.length, async read(position: number, length: number) { return bytes.subarray(position, position + length); } };
  const metadata = readImageMetadata(bytes);
  expect(metadata).toMatchObject({ format: "fits", width: 3, height: 2, channels: 1, hasAlpha: false });
  expect(await readImageMetadataFromSource(source, new AbortController().signal)).toEqual(metadata);
  expect(Array.from(decodeImage(bytes).data).filter((_, index) => index % 4 === 0)).toEqual([128, 32, 16, 0, 64, 255]);
  expect(() => decodeImage(bytes, { limitInputPixels: 5 })).toThrow("pixel limit");
});

// Recorded ImageMagick 7.1.2-35 Q16-HDRI values, including BZERO and row reversal.
it.each(["buffered", "retained", "sync"] as const)("converts high-depth FITS and selects/identifies cube planes through %s", async mode => {
  const high = fits(["BITPIX  =                   16", "BZERO   =                32768"], [128, 0, 255, 255, 0, 0, 0, 1, 64, 0, 127, 255]);
  const cube = fits(["NAXIS   =                    3", "NAXIS3  =                    2"], [0, 64, 255, 128, 32, 16, 255, 192, 0, 127, 223, 239]);
  const files = new Map([["/high.fits", high], ["/cube.fits", cube]]), filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
  const run = (args: string[]) => mode === "sync" ? runMagickCliSync(args, files) : runMagickCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
  const read = (path: string) => mode === "retained" ? readFuseFile(filesystem, path) : files.get(path);
  expect(await run(["/high.fits", "-depth", "16", "-endian", "MSB", "gray:/high.raw"])).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await read("/high.raw")).toEqual(Uint8Array.of(128, 1, 192, 0, 255, 255, 0, 0, 127, 255, 128, 0));
  expect(await run(["/cube.fits[1]", "-depth", "8", "gray:/plane.raw"])).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await read("/plane.raw")).toEqual(Uint8Array.of(127, 223, 239, 255, 192, 0));
  expect(await run(["identify", "-format", "%s:%wx%h\\n", "/cube.fits"])).toMatchObject({ exitCode: 0, stdout: "0:3x2\n1:3x2\n", stderr: "" });
  expect(await run(["/cube.fits[2]", "/high.raw"])).toMatchObject({ exitCode: 1 });
  expect(await read("/high.raw")).toEqual(Uint8Array.of(128, 1, 192, 0, 255, 255, 0, 0, 127, 255, 128, 0));
});
