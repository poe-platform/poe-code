import assert from "node:assert/strict";
import { test } from "node:test";
import { evalSyncDate } from "./date.js";
import { createDateCommand } from "./index.js";

for (const literal of ["x", "é🙂"]) {
  test(`synchronous date batch enforces the exact UTF-8 output limit for ${literal}`, () => {
    const args = ["-f", "-", "+" + literal];
    const input = new TextEncoder().encode("@0\n@1\n");
    const expected = (literal + "\n").repeat(2);
    const bytes = Buffer.byteLength(expected);
    for (const maxOutputBytes of [bytes - 1, bytes, Infinity]) {
      const command = createDateCommand({ limits: { maxOutputBytes } });
      assert.equal(evalSyncDate(args, undefined, command.execute, undefined, undefined, input),
        maxOutputBytes < bytes ? undefined : expected);
    }
  });
}

test("synchronous date batch preserves empty input and malformed input fallback", () => {
  for (const [input, expected] of [
    ["", ""], ["@0", "x\n"], ["@0\n", "x\n"],
    ["@0\ninvalid\n", undefined], ["@0\0\n", undefined],
  ] as const) {
    const bytes = new TextEncoder().encode(input);
    assert.equal(evalSyncDate(["-f", "-", "+x"], undefined, undefined, undefined, undefined, bytes), expected);
    assert.equal(evalSyncDate(["-f", "dates", "+x"], undefined, undefined, () => bytes), expected);
  }
  assert.equal(evalSyncDate(["-f", "-", "+x"], undefined), undefined);
  assert.equal(evalSyncDate(["-f", "dates", "+x"], undefined), undefined);
  assert.equal(evalSyncDate(["-f", "-", "+x"], undefined, undefined, undefined, undefined, Uint8Array.of(255)), undefined);
});

test("synchronous date batch keeps the 16384-byte input eligibility boundary", () => {
  const args = ["-f", "-", "+x"];
  const input = "@00\n".repeat(4096);
  assert.equal(evalSyncDate(args, undefined, undefined, undefined, undefined, new TextEncoder().encode(input)), "x\n".repeat(4096));
  assert.equal(evalSyncDate(args, undefined, undefined, undefined, undefined, new TextEncoder().encode(input + "\n")), undefined);
});
