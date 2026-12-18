import assert from "node:assert/strict";
import { test } from "node:test";
import { encoder, output } from "../../src/commands/internal.js";
import type { CommandContext } from "../../src/contracts/index.js";

test("bundled output admits its UTF-8 allocation before encoding or writing", async t => {
  const reason = new Error("memory denied");
  const write = t.mock.fn(async () => {});
  const reserve = t.mock.fn((bytes: number): (() => void) => {
    assert.equal(bytes, 32);
    throw reason;
  });
  const context = {
    signal: new AbortController().signal,
    stdout: { write }, memoryBudget: { reserve },
  } as unknown as CommandContext;
  const encode = t.mock.method(encoder, "encode");
  await assert.rejects(async () => output(context, "é".repeat(16)), error => error === reason);
  assert.equal(reserve.mock.callCount(), 1);
  assert.equal(encode.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);
});
