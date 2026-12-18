import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { proxyFs, run } from "./helpers.js";

for (const scenario of [
  { name: "one-byte input", args: ["input"], limits: { maxInputBytes: 1 }, lengths: [1, 1], releases: 1, error: "input" },
  { name: "one-byte filename list", args: ["-f", "names"], limits: { maxArgumentBytes: 10 }, lengths: [1, 1], releases: 1, error: "argument" },
  { name: "filename list input allowance", args: ["-f", "names"], limits: { maxInputBytes: 1 }, lengths: [1, 1], releases: 1, error: "input" },
  { name: "two operands", args: ["input", "input"], limits: { maxInputBytes: 7 }, lengths: [7, 1, 1, 1], releases: 2, error: "input" },
  { name: "list and operand", args: ["-f", "names"], limits: { maxInputBytes: 7 }, lengths: [7, 1, 1, 1], releases: 2, error: "input" },
  { name: "shrinking final chunk", args: ["input"], limits: { maxInputBytes: 5, maxChunkBytes: 3 }, lengths: [3, 2, 1], releases: 1, error: "input" },
  { name: "exact input", args: ["input"], limits: { maxInputBytes: 6 }, lengths: [6, 1], releases: 1, error: "" },
  { name: "exact filename list", args: ["-f", "names"], limits: { maxArgumentBytes: 15 }, lengths: [6, 1, 16384, 256 * 1024], releases: 2, error: "" },
  { name: "exact shared input", args: ["-f", "names"], limits: { maxInputBytes: 12 }, lengths: [12, 6, 6, 1], releases: 2, error: "" },
  { name: "exhausted input before operand", args: ["input", "input"], limits: { maxInputBytes: 6 }, lengths: [6, 1, 1], releases: 2, error: "input" },
  { name: "sniff cap without EOF probe", args: ["input"], limits: { maxInputBytes: 1, maxSniffBytes: 1 }, lengths: [1], releases: 1, error: "" },
]) {
  test(`backing read admission: ${scenario.name}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", Buffer.from("hello\n"));
    await writeFuseFile(memory, "/names", Buffer.from("input\n"));
    const lengths: number[] = [];
    let released = 0;
    const fs = proxyFs(memory, {
      async read(...args: Parameters<typeof memory.read>) {
        lengths.push(args[3]);
        return memory.read(...args);
      },
      async release(...args: Parameters<typeof memory.release>) {
        released++;
        await memory.release(...args);
      },
    });
    const result = await run(scenario.args, { limits: scenario.limits }, { fs });
    // A separate one-byte EOF probe is admitted only after a byte allowance is exhausted.
    assert.deepEqual(lengths, scenario.lengths);
    assert.equal(released, scenario.releases);
    assert.equal(result.exitCode, scenario.error ? 1 : 0);
    assert.equal(result.stderr, scenario.error ? `file: ${scenario.error} limit exceeded\n` : "");
    assert.ok(result.stderrBytes.length <= 64);
    if (!scenario.error) assert.equal(result.stdout, scenario.limits.maxSniffBytes === 1
      ? "input: ASCII text, with no line terminators\n" : "input: ASCII text\n");
  });
}


test("finite input allowance ignores reported size and closes conclusive prefixes without probing", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.from("%PDF-1.7\n" + " ".repeat(100)));
  const lengths: number[] = [];
  let released = 0;
  const fs = proxyFs(memory, {
    async getattr(...args: Parameters<typeof memory.getattr>) {
      return { ...await memory.getattr(...args), size: 1n << 60n };
    },
    async read(...args: Parameters<typeof memory.read>) {
      lengths.push(args[3]);
      return memory.read(...args);
    },
    async release(...args: Parameters<typeof memory.release>) {
      released++;
      await memory.release(...args);
    },
  });
  const result = await run(["-bi", "input"], { limits: { maxInputBytes: 33 } }, { fs });
  assert.deepEqual(lengths, [33]);
  assert.equal(released, 1);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "application/pdf; charset=binary\n");
});

for (const maxChunkBytes of [Infinity, 32768]) test(`large file reads preserve classification with chunk limit ${maxChunkBytes}`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.alloc(1024 * 1024 + 17, 65));
  const lengths: number[] = [];
  const fs = proxyFs(memory, {
    async read(...args: Parameters<typeof memory.read>) {
      lengths.push(args[3]);
      return memory.read(...args);
    },
  });
  const result = await run(["-bi", "input"], { limits: { maxChunkBytes } }, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "text/plain; charset=us-ascii\n");
  assert.equal(lengths[0], 16384);
  const width = Math.min(256 * 1024, maxChunkBytes);
  assert.ok(lengths.slice(1).every(length => length === width));
  assert.equal(lengths.length, 2 + Math.ceil((1024 * 1024 + 17 - 16384) / width));
});
