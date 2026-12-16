import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, type FuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { registerInternalYieldCheckpoint } from "safe-bash-contracts/yield";
import { createShufCommand } from "./shuf.js";
import { ShufStorage } from "./storage.js";

async function shuffle(input: Uint8Array, args: string[] = [], options: {
  statSize?: bigint; stdin?: boolean; entropy?: Uint8Array; memoryBudget?: CommandContext["memoryBudget"];
  signal?: AbortSignal; maxInputBytes?: number; maxSampleSize?: number;
} = {}) {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input", input);
  await writeFuseFile(backing, "/random", options.entropy ?? Uint8Array.from({ length: Math.max(input.length * 2, 64) }, (_, i) => i % 251));
  const fs: FuseFileSystem = new Proxy(backing, { get(target, key) {
    if (key === "getattr" && options.statSize !== undefined) return async (...args: Parameters<FuseFileSystem["getattr"]>) => {
      const stat = await target.getattr(...args); return { ...stat, size: options.statSize! };
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const chunks: Uint8Array[] = []; let stderr = "";
  const result = await createShufCommand({
    ...(options.maxInputBytes === undefined ? {} : { maxInputBytes: options.maxInputBytes }),
    ...(options.maxSampleSize === undefined ? {} : { maxSampleSize: options.maxSampleSize }),
  }).execute({ command: "shuf", args: ["--random-source=/random", ...args, ...(options.stdin ? [] : ["/input"])],
    fs, cwd: "/", env: { LC_ALL: "C" }, signal: options.signal ?? new AbortController().signal,
    ...(options.memoryBudget ? { memoryBudget: options.memoryBudget } : {}),
    stdin: toByteSource(input), stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout: Buffer.concat(chunks), stderr, file: await readFuseFile(backing, "/input") };
}

test("bounded full permutations avoid per-record paged payload and shuffle-table operations", async t => {
  const input = Buffer.from(Array.from({ length: 4096 }, (_, i) => `${i}\n`).join(""));
  const append = t.mock.method(ShufStorage.prototype, "append");
  const read = t.mock.method(ShufStorage.prototype, "read");
  const write = t.mock.method(ShufStorage.prototype, "write");
  const result = await shuffle(input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdout.toString().trimEnd().split("\n").sort(), input.toString().trimEnd().split("\n").sort());
  assert.ok(append.mock.callCount() + read.mock.callCount() + write.mock.callCount() < 32,
    `paged calls: ${append.mock.callCount() + read.mock.callCount() + write.mock.callCount()}`);
});

for (const delimiter of [10, 0]) test(`packed records match paged stdin for delimiter ${delimiter}, including an unterminated tail`, async () => {
  const input = Buffer.from(Array.from({ length: 100 }, (_, i) => `record-${i}`).join(String.fromCharCode(delimiter)));
  const args = delimiter === 0 ? ["-z"] : [];
  const expected = await shuffle(input, args, { stdin: true });
  assert.equal(expected.exitCode, 0, expected.stderr);
  assert.deepEqual(await shuffle(input, args), expected);
  const sameFile = await shuffle(input, [...args, "-o", "/input"]);
  assert.equal(sameFile.exitCode, 0, sameFile.stderr);
  assert.deepEqual(Buffer.from(sameFile.file), expected.stdout);
});

for (const statSize of [0n, 5n, 1000n, 8388599n]) test(`input size changes preserve consumed records (reported ${statSize})`, async () => {
  const input = Buffer.from("first\nsecond\nthird\nlast");
  assert.deepEqual(await shuffle(input, [], { statSize }), await shuffle(input, [], { stdin: true }));
});

test("packed input still enforces actual byte and record quotas", async () => {
  const input = Buffer.from("first\nsecond\nthird\nlast");
  for (const options of [{ maxInputBytes: 8 }, { maxSampleSize: 2 }]) {
    const result = await shuffle(input, [], { statSize: 1n, ...options });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.includes(Object.keys(options)[0]!));
  }
});

test("packed data and shared dense table reserve and release their working bytes", async () => {
  let live = 0, peak = 0, reservations = 0;
  const input = Buffer.from("first\nsecond\nthird\nlast\n");
  const result = await shuffle(input, [], { memoryBudget: { reserve(bytes) {
    live += bytes; peak = Math.max(peak, live); reservations++;
    return () => { live -= bytes; assert.ok(live >= 0); };
  } } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(reservations >= 2);
  assert.equal(peak, input.length + 1 + (input.length + 1) * 4 + 4 * 4);
  assert.equal(live, 0);
});

test("packed scanning yields to cancellation and retires its reservation", async () => {
  const controller = new AbortController(), reason = new Error("cancel packed input");
  let live = 0;
  registerInternalYieldCheckpoint(controller.signal, () => { if (live) controller.abort(reason); });
  await assert.rejects(shuffle(Buffer.from("x\n".repeat(4096)), [], { signal: controller.signal,
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
  }), error => error === reason);
  assert.equal(live, 0);
});


test("growing input replays a consumed chunk and a split record before the remaining stream", async () => {
  const input = Buffer.from("x".repeat(65530) + "\nlast\nmore\n");
  assert.deepEqual(await shuffle(input, [], { statSize: 65536n }), await shuffle(input, [], { stdin: true }));
});

test("packed repeat and partial selection preserve the entropy sequence", async () => {
  const input = Buffer.from("first\nsecond\nthird\nlast");
  for (const args of [["-r", "-n20"], ["-n2"]]) {
    assert.deepEqual(await shuffle(input, args), await shuffle(input, args, { statSize: 0n }));
  }
});

test("entropy exhaustion preserves same-file output and releases packed and dense memory", async () => {
  let live = 0;
  const input = Buffer.from("first\nsecond\nthird\nlast");
  const result = await shuffle(input, ["-o", "/input"], { entropy: new Uint8Array(),
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "shuf: '/random': end of file\n");
  assert.deepEqual(Buffer.from(result.file), input);
  assert.equal(live, 0);
});

test("dense table admission failure releases the already reserved packed input", async () => {
  let live = 0, calls = 0;
  const result = await shuffle(Buffer.from("a\nb\nc\n"), [], { memoryBudget: { reserve(bytes) {
    if (++calls === 2) throw new Error("working memory exhausted");
    live += bytes;
    return () => { live -= bytes; };
  } } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.equal(calls, 2);
  assert.equal(live, 0);
});

for (const length of [5 * 1024 * 1024, 8 * 1024 * 1024 - 9]) {
  test(`packed capacity admits ${length} bytes without paging`, async t => {
    const input = Buffer.alloc(length, 120);
    input[length - 1] = 10;
    const append = t.mock.method(ShufStorage.prototype, "append");
    let live = 0, peak = 0;
    const result = await shuffle(input, [], { memoryBudget: { reserve(bytes) {
      live += bytes; peak = Math.max(peak, live);
      return () => { live -= bytes; };
    } } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, input);
    assert.equal(append.mock.callCount(), 0);
    assert.ok(peak <= 8 * 1024 * 1024);
    assert.equal(live, 0);
  });
}

test("packed capacity falls back when a single row exceeds the budget", async t => {
  const input = Buffer.alloc(8 * 1024 * 1024 - 8, 120);
  input[input.length - 1] = 10;
  const append = t.mock.method(ShufStorage.prototype, "append");
  const result = await shuffle(input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdout, input);
  assert.ok(append.mock.callCount() > 0);
});

test("dense finalized slots preserve identity picks and displaced picks", async () => {
  const input = Buffer.from("a\nb\nc\nd\ne\nf\n");
  for (const entropy of [new Uint8Array(64), new Uint8Array(64).fill(37)]) {
    const expected = await shuffle(input, [], { stdin: true, entropy });
    assert.deepEqual(await shuffle(input, [], { entropy }), expected);
    assert.equal(new Set(expected.stdout.toString().trim().split("\n")).size, 6);
  }
});
