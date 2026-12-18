import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncDd } from "../../src/commands/dd/index.js";

test("bundled dd declines retained output without a reader and preserves bytes with one", (t) => {
  const bytes = (value: string) => new TextEncoder().encode(value);
  for (const [operand, expected] of [["conv=notrunc", "Xbcdef"], ["seek=2", "abX"]] as const) {
    let output: Uint8Array = bytes("abcdef");
    const args = ["of=/output", "bs=1", "status=none", operand];
    const write = t.mock.fn((_path: string, data: Uint8Array) => { output = data; return true; });
    const result = evalSyncDd(bytes("X"), args, undefined, write);
    assert.equal(write.mock.callCount(), 0);
    assert.equal(result, undefined);
    assert.deepEqual(output, bytes("abcdef"));
    assert.equal(evalSyncDd(bytes("X"), args, () => output, write), "");
    assert.deepEqual(output, bytes(expected));
  }
});
