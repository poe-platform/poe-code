import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeByteText, encodeByteText } from "./text/byte-text.js";
import { Budget } from "./text/budget.js";
import { ReplacementBuffer } from "./text/replacement-buffer.js";

test("UTF-8 decoding batches dense characters and preserves astral and malformed byte offsets", () => {
  const text = "a".repeat(1023) + "🌍é\udcff" + "b".repeat(2048);
  const bytes = encodeByteText(text);
  const decoded = decodeByteText(bytes);
  assert.equal(decoded.text, text);
  assert.equal(decoded.offsets?.[1023], 1023);
  assert.equal(decoded.offsets?.[1024], 1023);
  assert.equal(decoded.offsets?.[1025], 1027);
  assert.equal(decoded.offsets?.[1026], 1029);
  assert.equal(decoded.offsets?.[1027], 1030);
  assert.equal(decoded.offsets?.[text.length], bytes.length);
  assert.deepEqual(decodeByteText("ascii"), { text: "ascii" });
});

test("unlimited replacements flatten dense fragments and preserve split surrogate pairs", async () => {
  const budget = new Budget({ signal: new AbortController().signal } as ConstructorParameters<typeof Budget>[0], {});
  const buffer = new ReplacementBuffer(budget);
  for (let index = 0; index < 1023; index++) await buffer.append("x");
  await buffer.append("\ud83c");
  await buffer.append("\udf0d");
  for (let index = 0; index < 2048; index++) await buffer.append("é");
  assert.equal(await buffer.finish(), "x".repeat(1023) + "🌍" + "é".repeat(2048));
  assert.equal(budget.stepsUsed, 3 * 3073);
  await buffer.append("discard".repeat(2000));
  buffer.clear();
  assert.equal(await buffer.finish(), "");
  await buffer.append("reused");
  assert.equal(await buffer.finish(), "reused");
});

for (const limit of [8192, Infinity]) {
  test(`cancelled replacement clears pending and completed batches with limit ${limit}`, async () => {
    const controller = new AbortController();
    const budget = new Budget({ signal: controller.signal } as ConstructorParameters<typeof Budget>[0], { maxBufferBytes: limit });
    const buffer = new ReplacementBuffer(budget);
    try {
      for (let index = 0; index < 1025; index++) await buffer.append("x");
      controller.abort("cancelled");
      await assert.rejects(buffer.finish(), error => error === "cancelled");
    } finally { buffer.clear(); }
    budget.resetForRun({ signal: new AbortController().signal } as ConstructorParameters<typeof Budget>[0], { maxBufferBytes: limit });
    assert.equal(buffer.remaining, limit);
    await buffer.append("fresh");
    assert.equal(await buffer.finish(), "fresh");
  });
}
