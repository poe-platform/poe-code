import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncIconv } from "./index.js";

for (const [from, to] of [["UTF-8", "UTF-8"], ["LATIN1", "UTF-8"], ["UTF-8", "ASCII"]]) {
  const args = ["-f", from!, "-t", to!];
  for (const operands of [[], ["first"], ["first", "second"], ["first", "-", "second"]]) {
    for (const existing of [false, true]) {
      for (const nonempty of [false, true]) {
        test(`sync iconv ${from} to ${to}, ${operands.join(" ") || "stdin"}, ${existing ? "existing" : "absent"} output, ${nonempty ? "nonempty" : "empty"} input`, t => {
          const input = nonempty ? Uint8Array.of(65) : new Uint8Array();
          const previous = existing ? new TextEncoder().encode("previous report") : undefined;
          let output: Uint8Array | undefined = previous;
          const write = t.mock.fn((_path: string, bytes: Uint8Array) => {
            output = bytes;
            return true;
          });
          const result = evalSyncIconv(input, [...args, "-o", "output", ...operands], () => input, write);
          assert.deepEqual(result, new Uint8Array());
          assert.equal(write.mock.callCount(), nonempty ? 1 : 0);
          if (nonempty) {
            const expected = new Uint8Array(operands.length || 1).fill(65);
            assert.deepEqual(output, expected);
            assert.deepEqual(write.mock.calls[0]!.arguments, ["output", expected]);
          } else {
            assert.equal(output, previous);
          }
        });
      }
    }
  }

  test(`sync iconv ${from} to ${to} handles empty stdout`, () => {
    assert.deepEqual(evalSyncIconv(new Uint8Array(), args), new Uint8Array());
  });
}

test("sync iconv retains output eligibility checks for empty input", t => {
  const args = ["-f", "UTF-8", "-t", "UTF-8", "-o"];
  const input = new Uint8Array();
  const write = t.mock.fn(() => true);
  assert.equal(evalSyncIconv(input, [...args, "output"]), undefined);
  for (const path of ["output/", "../output", "dir/../output"]) {
    assert.equal(evalSyncIconv(input, [...args, path], undefined, write), undefined);
  }
  assert.equal(write.mock.callCount(), 0);
});
