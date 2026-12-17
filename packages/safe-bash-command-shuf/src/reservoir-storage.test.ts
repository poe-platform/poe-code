import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createShufCommand } from "./index.js";
import { RandomIntegers } from "./random.js";
import { toByteSource } from "safe-bash-contracts";

for (const replace of [false, true]) for (const length of [2, 16384]) {
  test(`reservoir storage stays bounded when ${length}-byte records are ${replace ? "replaced" : "discarded"}`, async t => {
    const backing = createMemoryFuseFileSystem();
    t.mock.method(RandomIntegers.prototype, "choose", async (size: bigint) => replace ? 0n : size - 1n);
    const count = length === 2 ? 2048 : 64;
    const quota = length === 2 ? 16384 : 256 * 1024;
    const record = (i: number) => String.fromCharCode(65 + i % 26).repeat(length - 1) + "\n";
    let peak = 0, live = 0, reads = 0, stdout = "", stderr = "";
    const fs: FuseFileSystem = new Proxy(backing, { get(target, key) {
      if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
        peak = Math.max(peak, Number(args[2]) + args[3].length);
        if (peak > quota) throw new FsError("ENOSPC");
        return target.write!(...args);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await createShufCommand().execute({
      command: "shuf", args: ["-n1"], fs, cwd: "/", env: { LC_ALL: "C" },
      signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      stdin: { async *[Symbol.asyncIterator]() {
        for (let i = 0; i < count; i++) { reads++; yield new TextEncoder().encode(record(i)); }
      } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(reads, count);
    assert.equal(stdout, record(replace ? count - 1 : 0));
    assert.ok(peak <= quota);
    assert.equal(live, 0);
    assert.deepEqual(await readFuseDirectory(backing, "/"), []);
  });
}

for (const delimiter of ["\n", "\0"]) for (const count of [2, 8]) {
  test(`reservoir preserves growing, shrinking and unterminated records (${JSON.stringify(delimiter)}, n=${count})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/entropy", new Uint8Array(64));
    const records = ["first", "second", "x".repeat(40000), "", "last".repeat(10000)];
    const input = new TextEncoder().encode(records.join(delimiter));
    let stdout = "", stderr = "", live = 0;
    const result = await createShufCommand().execute({
      command: "shuf", args: [`-n${count}`, "--random-source=/entropy", ...(delimiter === "\0" ? ["-z"] : [])],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      stdin: { async *[Symbol.asyncIterator]() { for (let offset = 0; offset < input.length; offset += 997) yield input.subarray(offset, offset + 997); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    // With zero entropy each subsequent record replaces slot zero, and the
    // final permutation keeps slot order. A larger sample retains all records.
    assert.equal(stdout, (count === 2 ? [records.at(-1), records[1]] : records).join(delimiter) + delimiter);
    assert.equal(live, 0);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  });
}

for (const [input, limits, diagnostic] of [
  ["abc\ndef\n", { maxInputBytes: 7 }, "maxInputBytes"],
  ["abc\ndef\n", { maxSampleSize: 1 }, "maxSampleSize"],
  ["abc\ndefghij", { maxInputBytes: 7 }, "maxInputBytes"],
] as const) test(`reservoir retains ${diagnostic} admission for ${JSON.stringify(input)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", live = 0;
  const result = await createShufCommand({ limits }).execute({
    command: "shuf", args: ["-n2"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "");
  assert.equal(stderr, `shuf: ${diagnostic} limit exceeded\n`);
  assert.equal(live, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
