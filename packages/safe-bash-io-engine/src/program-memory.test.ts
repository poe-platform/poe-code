import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { readProgram } from "./commands/text-programs/shared.js";

function ledger(rejectAt = Infinity) {
  let live = 0;
  const requests: number[] = [];
  const failure = new Error("memory denied");
  return {
    requests, failure,
    get live() { return live; },
    reserve(size: number) {
      requests.push(size);
      if (requests.length === rejectAt) throw failure;
      live += size;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= size; };
    },
  };
}

test("denies script storage before copying or decoding backend bytes", async t => {
  const fs = createMemoryFuseFileSystem();
  const memory = ledger(1);
  await writeFuseFile(fs, "/script", new Uint8Array(64).fill(120));
  const read = t.mock.method(fs, "read", async () => { assert.fail("read before admission"); });
  const context = { fs, cwd: "/", signal: new AbortController().signal, memoryBudget: memory } as unknown as CommandContext;
  try {
    await assert.rejects(readProgram(context, "script"), error => error === memory.failure);
    assert.equal(read.mock.callCount(), 0);
    assert.equal(memory.live, 0);
  } finally { await fs.destroy(); }
});

for (const rejectAt of [Infinity, 1, 2, 3, 4, 5, 6, 7, 8]) test(`tiny reads release every reservation when denial is ${rejectAt}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const memory = ledger(rejectAt);
  const chunks = [new Uint8Array(32).fill(120), new Uint8Array(32).fill(255), new Uint8Array()];
  await writeFuseFile(fs, "/script", new Uint8Array(64));
  let index = 0;
  const release = t.mock.method(fs, "release");
  t.mock.method(fs, "read", async () => {
    assert.ok(memory.live >= 64, "read capacity must already be admitted");
    return chunks[index++]!;
  });
  const decode = String.fromCharCode;
  t.mock.method(String, "fromCharCode", (...codes: number[]) => {
    assert.ok(memory.live >= 64 + 2 * codes.length + 8 + 8 * codes.length);
    return decode(...codes);
  });
  const context = { fs, cwd: "/", signal: new AbortController().signal, memoryBudget: memory } as unknown as CommandContext;
  try {
    if (rejectAt === Infinity) {
      const program = await readProgram(context, "script");
      assert.equal(program.text, "x".repeat(32) + "\xff".repeat(32));
      assert.equal(memory.live, 128, "only the final decoded program remains admitted");
      program.release();
      program.release();
    } else {
      await assert.rejects(readProgram(context, "script"), error => error === memory.failure);
      assert.equal(memory.requests.length, rejectAt);
    }
    assert.equal(memory.live, 0);
    assert.equal(release.mock.callCount(), 1);
  } finally { await fs.destroy(); }
});

for (const ending of ["abort", "read failure", "decode failure", "close failure"] as const) test(`cleans up program storage on ${ending}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const memory = ledger();
  const controller = new AbortController();
  const failure = new Error(ending);
  await writeFuseFile(fs, "/script", Uint8Array.of(0, 128, 255));
  const originalRead = fs.read.bind(fs);
  let reads = 0;
  t.mock.method(fs, "read", async (...args: Parameters<typeof fs.read>) => {
    if (++reads === 2) {
      if (ending === "abort") controller.abort(failure);
      if (ending === "read failure") throw failure;
    }
    return originalRead(...args);
  });
  const originalRelease = fs.release.bind(fs);
  const release = t.mock.method(fs, "release", async (...args: Parameters<typeof fs.release>) => {
    await originalRelease(...args);
    if (ending === "close failure") throw failure;
  });
  if (ending === "decode failure") t.mock.method(String, "fromCharCode", () => { throw failure; });
  const context = { fs, cwd: "/", signal: controller.signal, memoryBudget: memory } as unknown as CommandContext;
  try {
    await assert.rejects(readProgram(context, "script"), error => error === failure);
    assert.equal(memory.live, 0);
    assert.equal(release.mock.callCount(), 1);
  } finally { await fs.destroy(); }
});

for (const contents of [new Uint8Array(), Uint8Array.of(0, 128, 255), new Uint8Array(10000).fill(233)]) test(`preserves Latin1 and unlimited defaults for ${contents.length} bytes`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/script", contents);
  // Data input budgets are unrelated to script loading.
  const context = { fs, cwd: "/", signal: new AbortController().signal, inputBudget: { maxBytes: 0 } } as unknown as CommandContext;
  try {
    const program = await readProgram(context, "script");
    assert.deepEqual(Array.from(program.text, character => character.charCodeAt(0)), Array.from(contents));
    program.release();
  } finally { await fs.destroy(); }
});
