import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { expect, it } from "vitest";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createInputReader } from "./media.js";
import { openProbeStream, sniffMediaStream } from "./stream-input.js";

for (const length of [0, 2, 12, 100]) it(`replays all ${length} bytes of an unknown stream with borrowed chunks`, async () => {
  const expected = Uint8Array.from({ length }, (_, i) => i + 1), borrowed = new Uint8Array(7), admitted: number[] = [];
  let closed = false;
  async function* source() { try {
    for (let offset = 0; offset < length; offset += borrowed.length) {
      borrowed.fill(255); const part = expected.subarray(offset, offset + borrowed.length); borrowed.set(part); yield borrowed.subarray(0, part.length);
    }
  } finally { closed = true; } }
  const result = await sniffMediaStream(source(), new AbortController().signal, total => admitted.push(total));
  expect([...result.prefix]).toEqual([...expected.subarray(0, 12)]);
  const actual: number[] = [];
  for await (const chunk of result.stream) actual.push(...chunk);
  expect(actual).toEqual([...expected]); expect(closed).toBe(true);
  if (length) { expect(admitted.at(-1)).toBe(length); expect(admitted.every((v, i) => i === 0 || v > admitted[i - 1]!)).toBe(true); }
});

it("closes the borrowed source if cancellation arrives between sniffing and replay", async () => {
  const controller = new AbortController(); let closed = false;
  async function* source() { try { yield new TextEncoder().encode("RIFF1234WAVEtail"); yield new Uint8Array(3); } finally { closed = true; } }
  const result = await sniffMediaStream(source(), controller.signal, () => {});
  controller.abort(new Error("cancelled between phases"));
  await expect(result.stream.next()).rejects.toThrow("cancelled between phases"); expect(closed).toBe(true);
});

it("does not request another chunk until the replay consumer resumes", async () => {
  let calls = 0;
  async function* source() { calls++; yield new Uint8Array(100); calls++; yield new Uint8Array(100); }
  const { stream } = await sniffMediaStream(source(), new AbortController().signal, () => {});
  expect(calls).toBe(1); expect((await stream.next()).value?.length).toBe(12); expect(calls).toBe(1);
  expect((await stream.next()).value?.length).toBe(88); expect(calls).toBe(1);
  await stream.next(); expect(calls).toBe(2); await stream.return();
});

it("holds upstream while caller-backed storage is applying backpressure", async () => {

  const { withStagedProbeSource } = await import("./stream-input.js");
  const base = createMemoryFuseFileSystem();
  let release!: () => void, started!: () => void, reads = 0, first = true;
  const held = new Promise<void>(resolve => { release = resolve; }), writing = new Promise<void>(resolve => { started = resolve; });
  const fs = new Proxy(base, { get(target, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      if (first) { first = false; started(); await held; } return target.write!(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const chunks = Math.floor(defaultStorageCacheBytes / 16384) + 2;
  async function* input() { for (let i = 0; i < chunks; i++) { reads++; yield new Uint8Array(16384); } }
  const pending = withStagedProbeSource({ fs, cwd: "/", env: {}, signal: new AbortController().signal }, input(), async source => source.size);
  await writing; const before = reads;
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(reads).toBe(before); expect(reads).toBeLessThan(chunks);
  release(); expect(await pending).toBe(chunks * 16384); expect(await readFuseDirectory(base, "/")).toEqual([]);
});

for (const mode of ["stream", "buffered"] as const) it(`reads ${mode} file input in larger bounded chunks without changing bytes`, async () => {
  const memory = createMemoryFuseFileSystem();
  const expected = Uint8Array.from({ length: 1024 * 1024 + 17 }, (_, i) => i % 251);
  await writeFuseFile(memory, "/input", expected);
  const lengths: number[] = [];
  let released = 0;
  const fs = new Proxy(memory, { get(target, key) {
    if (key === "read") return async (...args: Parameters<typeof memory.read>) => {
      lengths.push(args[3]); return target.read(...args);
    };
    if (key === "release") return async (...args: Parameters<typeof memory.release>) => {
      released++; return target.release(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const context: CommandContext = { command: "ffprobe", ...createCommandArguments([]), cwd: "/", fs, env: {},
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write() {} } };
  let actual: Uint8Array;
  if (mode === "stream") {
    const chunks: Uint8Array[] = [];
    for await (const chunk of (await openProbeStream(context, "/input"))!) chunks.push(chunk.slice());
    actual = Buffer.concat(chunks);
  } else {
    const reader = createInputReader(context, new MediaBudgetTracker());
    try { actual = await reader("/input"); } finally { reader.dispose(); }
  }
  expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true);
  expect(lengths.length).toBeLessThanOrEqual(6);
  expect(Math.max(...lengths)).toBe(256 * 1024);
  expect(released).toBe(1);
});
