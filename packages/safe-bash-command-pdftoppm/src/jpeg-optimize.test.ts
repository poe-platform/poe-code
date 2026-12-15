import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { decode } from "jpeg-js";
import { expect, it } from "vitest";
import { createPdftoppmCommand, createPdftocairoCommand, runPdftoppmCli, runPdftocairoCli } from "./index.js";

function tables(bytes: Uint8Array) {
  const result: number[] = [];
  for (let at = 2; at < bytes.length;) {
    const marker = bytes[at + 1]!;
    if (marker === 0xda) break;
    const length = bytes[at + 2]! * 256 + bytes[at + 3]!;
    if (marker === 0xc4) result.push(...bytes.subarray(at + 4, at + 2 + length));
    at += 2 + length;
  }
  expect(result.length).toBeGreaterThan(0);
  return result;
}

for (const cairo of [false, true]) for (const retained of [false, true]) it.each(["n", "y"])(`optimizes Huffman tables without changing samples (cairo=${cairo}, retained=${retained}, progressive=%s)`, async progressive => {
  const doc = PdfDocument.create(), page = doc.addPage([32, 24]);
  for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) page.drawRect({ x: x * 4, y: y * 4, width: 4, height: 4,
    fill: { r: (x * 37 + y * 17) % 256 / 255, g: (x * 11 + y * 53) % 256 / 255, b: (x * 73 + y * 29) % 256 / 255 } });
  const input = doc.save();
  async function render(optimize: string) {
    const argv = ["-jpeg", "-singlefile", "-r", "72", "-jpegopt", `quality=90,progressive=${progressive}${optimize}`, "in.pdf", "out"];
    if (!retained) {
      const files = new Map([["in.pdf", input]]);
      expect((await (cairo ? runPdftocairoCli : runPdftoppmCli)(argv, files)).exitCode).toBe(0);
      return files.get("out.jpg")!;
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", input);
    const args = createCommandArguments(argv);
    let live = 0;
    const result = await (cairo ? createPdftocairoCommand() : createPdftoppmCommand()).execute({ command: cairo ? "pdftocairo" : "pdftoppm", args: args.args, argumentValues: args,
      cwd: "/", env: { TMPDIR: "/scratch" }, fs, stdin: (async function* () {})(), signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } }, stdout: { write: async () => {} }, stderr: { write: async () => {} } });
    expect(result.exitCode).toBe(0);
    expect(live).toBe(0);
    return readFuseFile(fs, "/out.jpg");
  }
  const baseline = await render(",optimize=n"), optimized = await render(",optimize=y");
  expect(tables(optimized)).not.toEqual(tables(baseline));
  expect(optimized.length).toBeLessThan(baseline.length);
  const actual = decode(optimized), expected = decode(baseline);
  expect([actual.width, actual.height]).toEqual([32, 24]);
  expect(actual.data).toEqual(expected.data);
  expect(await render("")).toEqual(baseline);
  expect(await render(",optimize=y,optimize=n")).toEqual(baseline);
});

for (const cairo of [false, true]) it.each(["cancel", "publication"])(`preserves existing optimized output and releases storage after %s (cairo=${cairo})`, async mode => {
  const doc = PdfDocument.create(); doc.addPage([32, 24]);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/in.pdf", doc.save());
  const sentinel = new TextEncoder().encode("KEEP"); await writeFuseFile(fs, "/out.jpg", sentinel);
  const args = createCommandArguments(["-jpeg", "-singlefile", "-r", "72", "-jpegopt", "optimize=y,progressive=y", "in.pdf", "out"]);
  const reason = Object.assign(new Error("late output failure"), { code: "EIO" });
  const guarded = new Proxy(fs, { get(target, key) {
    if (key === "publish") return async (...values: Parameters<NonNullable<typeof fs.publish>>) => {
      const source = values[2];
      values[2] = (async function* () { for await (const bytes of source) { yield bytes; if (mode === "cancel") controller.abort(reason); throw reason; } })();
      return fs.publish!(...values);
    };
    const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
  } });
  let live = 0;
  const result = (cairo ? createPdftocairoCommand() : createPdftoppmCommand()).execute({ command: cairo ? "pdftocairo" : "pdftoppm", args: args.args, argumentValues: args,
    cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, stdin: (async function* () {})(), signal: controller.signal,
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } }, stdout: { write: async () => {} }, stderr: { write: async () => {} } });
  if (mode === "cancel") await expect(result).rejects.toBe(reason);
  else expect((await result).exitCode).toBe(cairo ? 2 : 1);
  expect(live).toBe(0);
  expect(await readFuseFile(fs, "/out.jpg")).toEqual(sentinel);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
