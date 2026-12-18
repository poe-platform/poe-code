import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createCallerCommand } from "./index.js";

for (const [name, text] of [
  ["ASCII", "a".repeat(1025)],
  ["odd-prefix astral", "a" + "😀".repeat(512)],
  ["even-prefix astral", "aa" + "😀".repeat(511) + "a"],
] as const) {
  test(`caller checks cancellation after 1024 UTF-16 argument units: ${name}`, async () => {
    const reason = {};
    let checks = 0;
    const context = { args: [text],
      // Entry, argument entry, scan entry, then the 1024-unit checkpoint.
      signal: { throwIfAborted() { if (++checks === 4) throw reason; } },
      stdout: { write() { assert.fail("cancelled scan must not write stdout"); } },
      stderr: { write() { assert.fail("cancelled scan must not write stderr"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => createCallerCommand().execute(context), error => error === reason);
    assert.equal(checks, 4);
  });
}

for (const [name, file] of [
  ["ASCII", "a".repeat(4097)],
  ["odd-prefix astral", "a" + "😀".repeat(2048)],
  ["even-prefix astral", "aa" + "😀".repeat(2048)],
] as const) {
  test(`caller propagates cancellation during the UTF-8 filename scan: ${name}`, async () => {
    const reason = {};
    let checks = 0;
    const context = { args: [],
      // Entry, write entry, line, separator, filename entry, periodic checkpoint.
      signal: { throwIfAborted() { if (++checks === 6) throw reason; } },
      stdout: { write() { assert.fail("cancelled scan must not write stdout"); } },
      stderr: { write() { assert.fail("cancelled scan must not write stderr"); } },
    } as unknown as CommandContext;
    await assert.rejects(async () => createCallerCommand({ frames: [{ line: 1, file }] }).execute(context), error => error === reason);
    assert.equal(checks, 6);
  });
}

test("caller preserves exact UTF-8 output limits for paired and unpaired surrogates", async () => {
  for (const file of ["a".repeat(4097), "a" + "😀".repeat(2048), "aa" + "😀".repeat(2048), "é中\ud800x\udc00😀\ud800\ud800\udc00\udc00"]) {
    const expected = new TextEncoder().encode(`1 ${file}\n`);
    let writes = 0;
    const context = { args: [], signal: new AbortController().signal,
      stdout: { write(bytes: Uint8Array) { writes++; assert.deepEqual(bytes, expected); } },
      stderr: { write() { assert.fail("valid frame must not write stderr"); } },
    } as unknown as CommandContext;
    const frames = [{ line: 1, file }];
    assert.equal((await createCallerCommand({ frames, limits: { maxOutputBytes: expected.length } }).execute(context)).exitCode, 0);
    assert.equal(writes, 1);
    await assert.rejects(async () => createCallerCommand({ frames, limits: { maxOutputBytes: expected.length - 1 } }).execute(context), /output limit/);
    assert.equal(writes, 1);
  }
});
