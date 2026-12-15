import { readFileSync } from "node:fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { decode } from "jpeg-js";
import { expect, it } from "vitest";
import { createPdftoppmCommand, createPdftocairoCommand, runPdftoppmCli, runPdftocairoCli } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/jpeg-progressive.pdf", import.meta.url)));

for (const retained of [false, true]) it.each([
  ["pdftoppm", "-jpeg", 3],
  ["pdftoppm", "-jpegcmyk", 4],
  ["pdftocairo", "-jpeg", 3],
  ["pdftocairo", "-gray", 1],
] as const)(`honors progressive scans for %s %s (retained=${retained})`, async (command, mode, components) => {
  async function render(options: string) {
    const argv = ["-jpeg", mode, "-singlefile", "-rx", "72", "-ry", "96", "-jpegopt", options, "in.pdf", "out"];
    if (!retained) {
      const files = new Map([["in.pdf", input]]);
      const result = await (command === "pdftoppm" ? runPdftoppmCli : runPdftocairoCli)(argv, files);
      expect(result.exitCode, result.stderr).toBe(0);
      return files.get("out.jpg")!;
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", input);
    const args = createCommandArguments(argv);
    const result = await (command === "pdftoppm" ? createPdftoppmCommand() : createPdftocairoCommand()).execute({
      command, args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async () => {} }, stderr: { write: async () => {} },
    });
    expect(result.exitCode).toBe(0);
    return readFuseFile(fs, "/out.jpg");
  }
  const baseline = await render("quality=90,progressive=n,optimize=n");
  expect(await render("quality=90")).toEqual(baseline);
  const expected = decode(baseline);
  expect([expected.width, expected.height]).toEqual([32, 32]);
  for (const optimize of ["n", "y"]) {
    const progressive = await render(`quality=90,progressive=y,optimize=${optimize}`);
    const markers = [...progressive.keys()].filter(i => progressive[i] === 255 && progressive[i + 1] !== 0).map(i => progressive[i + 1]);
    expect(markers).toContain(0xc2);
    expect(markers).not.toContain(0xc0);
    expect(markers.filter(marker => marker === 0xda)).toHaveLength(components + 1);
    expect(progressive.subarray(14, 18)).toEqual(Uint8Array.of(0, 72, 0, 96));
    // Independent decoder: splitting scans must preserve every quantized coefficient.
    expect(decode(progressive)).toEqual(expected);
  }
  expect(await render("quality=90,progressive=y,progressive=n")).toEqual(baseline);
});

it.each([createPdftoppmCommand, createPdftocairoCommand])("preserves destinations and releases progressive memory on admission failure", async create => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", input);
  const sentinel = new TextEncoder().encode("KEEP");
  await writeFuseFile(fs, "/out.jpg", sentinel);
  const args = createCommandArguments(["-jpeg", "-singlefile", "-r", "72", "-jpegopt", "progressive=y", "in.pdf", "out"]);
  let live = 0;
  const memoryBudget = { reserve(bytes: number) {
    // The JPEG reservation includes eight rows, one output chunk, codec scratch,
    // and the progressive coefficients, after the page has already rendered.
    if (bytes === 32 * 8 * 4 + 2 * 65536 + 4 * 3 * 3 * 128) throw new Error("progressive memory quota");
    live += bytes; return () => { live -= bytes; };
  } };
  await expect(create().execute({ command: "pdftoppm", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal, memoryBudget,
    stdout: { write: async () => {} }, stderr: { write: async () => {} },
  })).rejects.toThrow("progressive memory quota");
  expect(live).toBe(0);
  expect(await readFuseFile(fs, "/out.jpg")).toEqual(sentinel);
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it.each([runPdftoppmCli, runPdftocairoCli])("admits progressive storage through the buffered SDK allocation callback", async run => {
  const args = ["-jpeg", "-singlefile", "-r", "72", "in.pdf", "out"];
  let baselineBytes = 0;
  expect((await run(args, new Map([["in.pdf", input]]), { onAllocateBytes: bytes => { baselineBytes += bytes; } })).exitCode).toBe(0);
  const sentinel = new TextEncoder().encode("KEEP"), files = new Map([["in.pdf", input], ["out.jpg", sentinel]]);
  let used = 0;
  await expect(run(["-jpegopt", "progressive=y", ...args], files, { onAllocateBytes: bytes => {
    used += bytes;
    if (used > baselineBytes + 1024) throw new Error("SDK memory quota");
  } })).rejects.toThrow("SDK memory quota");
  expect(files.get("out.jpg")).toEqual(sentinel);
});
