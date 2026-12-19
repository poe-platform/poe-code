import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { createSipsCommand } from "./index.js";

async function fixture(memoryBudget: CommandContext["memoryBudget"]) {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("original");
  const png = encodeImage({ width: 32, height: 32, channels: 4, data: new Uint8Array(32 * 32 * 4), format: "png", depth: "uchar", space: "srgb", density: 72, hasAlpha: true }, { format: "png" }).data;
  await writeFuseFile(fs, "/in.png", png);
  await writeFuseFile(fs, "/out.png", original);
  const controller = new AbortController();
  const context: CommandContext = {
    command: "sips", args: createCommandArguments(["-z", "24", "32", "in.png", "--out", "out.png"]).args,
    cwd: "/", env: {}, fs, signal: controller.signal, stdin: (async function* () {})(),
    stdout: { write: async () => {} }, stderr: { write: async () => {} },
    ...(memoryBudget ? { memoryBudget } : {}),
  };
  return { fs, original, png, context, controller };
}

it("refuses image working storage before replacing an existing destination", async () => {
  const sentinel = new Error("shared memory refused");
  let calls = 0;
  const input = await fixture({ reserve(bytes) { calls++; if (bytes > 0) throw sentinel; return () => {}; } });
  await expect(createSipsCommand().execute(input.context)).rejects.toBe(sentinel);
  expect(calls).toBeGreaterThan(0);
  expect(await readFuseFile(input.fs, "/out.png")).toEqual(input.original);
  expect(await readFuseFile(input.fs, "/in.png")).toEqual(input.png);
});

function ledger(onReserve?: (bytes: number, call: number) => void) {
  let live = 0, peak = 0, calls = 0;
  return {
    get live() { return live; }, get peak() { return peak; }, get calls() { return calls; },
    reserve(bytes: number) {
      expect(Number.isSafeInteger(bytes)).toBe(true);
      expect(bytes).toBeGreaterThan(0);
      calls++; onReserve?.(bytes, calls);
      live += bytes; peak = Math.max(peak, live);
      let released = false;
      return () => { expect(released).toBe(false); released = true; live -= bytes; expect(live).toBeGreaterThanOrEqual(0); };
    },
  };
}

it("balances overlapping image and page reservations through publication", async () => {
  const memory = ledger(), input = await fixture(memory);
  const publish = input.fs.publish!.bind(input.fs);
  input.fs.publish = async (...args) => {
    expect(memory.live).toBeGreaterThan(32 * 32 * 4 + 24 * 32 * 4);
    return publish(...args);
  };
  expect((await createSipsCommand().execute(input.context)).exitCode).toBe(0);
  expect(readImageMetadata(await readFuseFile(input.fs, "/out.png"))).toMatchObject({ width: 32, height: 24 });
  expect(memory.calls).toBeGreaterThan(1);
  expect(memory.peak).toBeGreaterThan(0);
  expect(memory.live).toBe(0);
});

it("preserves both files and retires earlier admissions after later refusals", async () => {
  const control = ledger(), baseline = await fixture(control);
  await createSipsCommand().execute(baseline.context);
  // Initial source copy, page admission, decode workspace, and final output read.
  for (const refusal of [1, 2, 5, control.calls]) {
    const sentinel = { refusal };
    const memory = ledger((_bytes, call) => { if (call === refusal) throw sentinel; });
    const input = await fixture(memory);
    await expect(createSipsCommand().execute(input.context)).rejects.toBe(sentinel);
    expect(memory.live).toBe(0);
    expect(await readFuseFile(input.fs, "/in.png")).toEqual(input.png);
    expect(await readFuseFile(input.fs, "/out.png")).toEqual(input.original);
  }
});

for (const mode of ["cancel", "publish failure", "invalid image"] as const) {
  it(`releases image reservations after ${mode}`, async () => {
    const sentinel = new Error(mode), memory = ledger(), input = await fixture(memory);
    if (mode === "invalid image") await writeFuseFile(input.fs, "/in.png", new Uint8Array([1, 2, 3]));
    else input.fs.publish = async (...args) => {
      for await (const bytes of args[2]) {
        expect(bytes.length).toBeGreaterThan(0);
        expect(memory.live).toBeGreaterThan(0);
        if (mode === "cancel") input.controller.abort(sentinel);
        throw sentinel;
      }
      throw new Error("Expected publication bytes");
    };
    const result = createSipsCommand().execute(input.context);
    if (mode === "invalid image") expect((await result).exitCode).toBe(1);
    else await expect(result).rejects.toBe(sentinel);
    expect(memory.peak).toBeGreaterThan(0);
    expect(memory.live).toBe(0);
    expect(await readFuseFile(input.fs, "/out.png")).toEqual(input.original);
  });
}

it("checks resized working storage before allocating a larger image", async () => {
  const sentinel = new Error("resize working storage refused");
  const memory = ledger(bytes => { if (bytes > 2 * 1024 * 1024) throw sentinel; });
  const input = await fixture(memory);
  const args = createCommandArguments(["-z", "512", "512", "in.png", "--out", "out.png"]).args;
  await expect(createSipsCommand().execute({ ...input.context, args })).rejects.toBe(sentinel);
  expect(memory.peak).toBeGreaterThan(0);
  expect(memory.live).toBe(0);
  expect(await readFuseFile(input.fs, "/out.png")).toEqual(input.original);
});
