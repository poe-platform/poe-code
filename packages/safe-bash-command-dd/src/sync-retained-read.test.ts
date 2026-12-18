import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncDd } from "./sync.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const operands of [["conv=notrunc"], ["seek=2"], ["oseek=2B"], ["seek=2", "oflag=seek_bytes"]]) {
  test(`sync dd declines ${operands.join(" ")} without a destination reader`, (t) => {
    const input = bytes("X");
    let output: Uint8Array = bytes("abcdef");
    const slice = t.mock.method(input, "slice");
    const write = t.mock.fn((_path: string, data: Uint8Array) => { output = data; return true; });
    const result = evalSyncDd(input, ["of=/output", "bs=1", "status=none", ...operands], undefined, write);
    assert.equal(write.mock.callCount(), 0);
    assert.equal(slice.mock.callCount(), 0);
    assert.deepEqual(output, bytes("abcdef"));
    assert.equal(result, undefined);
  });
}

for (const [operands, expected] of [
  [["conv=notrunc"], "Xbcdef"],
  [["seek=2"], "abX"],
  [["seek=2", "conv=notrunc"], "abXdef"],
  [["seek=8"], "abcdef\0\0X"],
] as const) {
  test(`sync dd retains destination bytes for ${operands.join(" ")}`, (t) => {
    let output: Uint8Array = bytes("abcdef");
    const read = t.mock.fn(() => output);
    assert.equal(evalSyncDd(bytes("X"), ["of=/output", "bs=1", "status=none", ...operands],
      read, (_path, data) => { output = data; return true; }), "");
    assert.equal(read.mock.callCount(), 1);
    assert.deepEqual(output, bytes(expected));
  });
}

test("sync dd does not require or call a reader for truncation, stdout or /dev/null", (t) => {
  const read = t.mock.fn(() => { throw new Error("unexpected read"); });
  for (const reader of [undefined, read]) {
    let output: Uint8Array = bytes("abcdef");
    assert.equal(evalSyncDd(bytes("X"), ["of=/output", "seek=0", "status=none"],
      reader, (_path, data) => { output = data; return true; }), "");
    assert.deepEqual(output, bytes("X"));
    assert.equal(evalSyncDd(bytes("X"), ["conv=notrunc", "status=none"], reader), "X");
    assert.equal(evalSyncDd(bytes("X"), ["of=/dev/null", "conv=notrunc", "seek=2", "status=none"], reader), "");
  }
  assert.equal(read.mock.callCount(), 0);
});
