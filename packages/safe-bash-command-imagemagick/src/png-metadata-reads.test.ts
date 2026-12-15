import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { deflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";
import { readFileSync } from "node:fs";

function png(count: number, extra: Uint8Array[] = []) {
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0)),
    ...Array.from({ length: count }, () => makeChunk("auDt", Uint8Array.of(1, 2, 3, 4))),
    ...extra,
    makeChunk("IDAT", deflateSync(Uint8Array.of(0, 255, 0, 0, 255))),
    makeChunk("IEND", new Uint8Array())
  ]);
}

it.each([0, 10, 100, 500, 2000])("bounds retained PNG metadata reads with %i ancillary chunks", async count => {
  const bytes = png(count), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", bytes);
  const read = vi.spyOn(fs, "read"), release = vi.spyOn(fs, "release");
  for (const options of [[], ["-ping"]]) {
    read.mockClear(); release.mockClear();
    const args = [...options, "/in.png"];
    const expected = runIdentifyCliSync(args, new Map([["/in.png", bytes]]));
    expect(expected.exitCode).toBe(0);
    expect(expected.stderr).toBe("");
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
    expect(read).toHaveBeenCalledTimes(Math.ceil(bytes.length / 4096));
    expect(read.mock.calls.every(call => call[3] <= 4096)).toBe(true);
    expect(release).toHaveBeenCalledOnce();
    expect(bytes.equals(await readFuseFile(fs, "/in.png"))).toBe(true);
  }
});

it("reuses format probes for an ordinary PNG", async () => {
  const bytes = readFileSync(new URL("./fixtures/image-ast/webp/radial-gradient.png", import.meta.url)), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", bytes);
  const read = vi.spyOn(fs, "read");
  for (const args of [["/in.png"], ["-ping", "/in.png"]]) {
    read.mockClear();
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(runIdentifyCliSync(args, new Map([["/in.png", bytes]])));
    expect(read).toHaveBeenCalledTimes(2);
  }
});

it.each([false, true])("preserves international versus legacy text properties (compressed=%s)", async compressed => {
  const bytes = png(10, [
    makeChunk("tEXt", Buffer.from("Legacy\0old text")),
    makeChunk("zTXt", Buffer.concat([Buffer.from("Zipped\0\0"), deflateSync("compressed legacy")])),
    makeChunk("iTXt", Buffer.concat([Buffer.from(`International\0${compressed ? "\x01" : "\0"}\0\0\0`), compressed ? deflateSync("hello 世界") : Buffer.from("hello 世界")]))
  ]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", bytes);
  for (const ping of [false, true]) {
    const args = [...(ping ? ["-ping"] : []), "-format", "%[Legacy]|%[Zipped]|%[International]", "/in.png"];
    const expected = runIdentifyCliSync(args, new Map([["/in.png", bytes]]));
    expect(expected.stdout).toBe(ping ? "||hello 世界" : "old text|compressed legacy|hello 世界");
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
  }
});

it.each(["valid", "crc", "compression"])("preserves mixed duplicate text keys and %s iTXt diagnostics", async corruption => {
  const international = makeChunk("iTXt", Buffer.from(`Comment\0${corruption === "compression" ? "\x02" : "\0"}\0\0\0international`));
  if (corruption === "crc") international[international.length - 1]! ^= 1;
  const bytes = png(0, [makeChunk("tEXt", Buffer.from("Comment\0legacy")), international]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", bytes);
  for (const ping of [false, true]) {
    const args = [...(ping ? ["-ping"] : []), "-format", "%[Comment]", "/in.png"];
    const expected = runIdentifyCliSync(args, new Map([["/in.png", bytes]]));
    expect(expected.stdout).toBe(corruption === "valid" ? "international" : "legacy");
    expect(expected.stderr).toBe("");
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
  }
});

it("reads international text following a large IDAT without consuming its payload", async () => {
  const bytes = Buffer.concat([
    png(0).subarray(0, 33),
    makeChunk("IDAT", deflateSync(new Uint8Array(1024 * 1024), { level: 0 })),
    makeChunk("iTXt", Buffer.from("Comment\0\0\0\0\0after pixels")),
    makeChunk("IEND", new Uint8Array())
  ]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", bytes);
  const read = vi.spyOn(fs, "read");
  expect(await runIdentifyCli(["-ping", "-format", "%[Comment]", "/in.png"], { filesystem: fs, cwd: "/" }))
    .toEqual({ exitCode: 0, stdout: "after pixels", stderr: "" });
  expect(read.mock.calls).toHaveLength(2);
  expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThanOrEqual(8192);
});
