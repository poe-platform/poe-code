import assert from "node:assert/strict";
import { test } from "node:test";
import { rawValues, readChunks } from "./input.js";
import { Budget, resolveJqLimits } from "./limits.js";

function source(text: string, size: number) {
  return (async function* () {
    const bytes = new TextEncoder().encode(text);
    yield new Uint8Array();
    for (let offset = 0; offset < bytes.length; offset += size) {
      yield bytes.subarray(offset, offset + size);
      yield new Uint8Array();
    }
  })();
}

for (const slurp of [false, true]) {
  for (const [name, files, lines] of [
    ["empty input", [""], []],
    ["empty lines", ["\n\n"], ["", ""]],
    ["CRLF", ["a\r\nb\r\n"], ["a\r", "b\r"]],
    ["trailing newline", ["a\nb\n"], ["a", "b"]],
    ["missing final newline", ["a\nb"], ["a", "b"]],
    ["split UTF-8", ["aé€😀\nzé"], ["aé€😀", "zé"]],
    ["multiple files", ["a", "", "b\nc\n", "d"], ["ab", "c", "d"]],
    ["read-chunk boundary", ["a".repeat(16383) + "😀\n"], ["a".repeat(16383) + "😀"]],
  ] as const) {
    test(`raw input preserves ${name}, slurp=${slurp}`, async () => {
      for (const size of name === "read-chunk boundary" ? [16384, 65536] : [1, 7, 16384, 65536]) {
        const budget = new Budget(resolveJqLimits(), new AbortController().signal);
        const sources = (async function* () { for (const file of files) yield source(file, size); })();
        const actual: string[] = [];
        for await (const value of rawValues(sources, budget, slurp)) actual.push(value);
        assert.deepEqual(actual, slurp ? [files.join("")] : lines);
      }
    });
  }
}

test("readChunks emits only nonempty chunks with any newline at the end", async () => {
  const text = "\n" + "x".repeat(32768) + "\r\nlast";
  for (const size of [7, 16384, 65536]) {
    const budget = new Budget(resolveJqLimits(), new AbortController().signal);
    let actual = "";
    for await (const chunk of readChunks(source(text, size), budget)) {
      assert.ok(chunk.length > 0 && chunk.length <= 16384);
      const newline = chunk.indexOf(10);
      assert.ok(newline === -1 || newline === chunk.length - 1);
      actual += new TextDecoder().decode(chunk);
    }
    assert.equal(actual, text);
  }
});

for (const slurp of [false, true]) {
  test(`raw input retains exact value and input limits, slurp=${slurp}`, async () => {
    for (const text of ["abc", "abc\n", "a\r\n"]) {
      const value = slurp || !text.endsWith("\n") ? text : text.slice(0, -1);
      const bytes = new TextEncoder().encode(JSON.stringify(value)).length;
      for (const size of [1, 65536]) {
        for (const limits of [
          { maxValueBytes: bytes, maxInputBytes: text.length },
          { maxValueBytes: bytes - 1 },
          { maxInputBytes: text.length - 1 },
        ]) {
          const budget = new Budget(resolveJqLimits(limits), new AbortController().signal);
          const sources = (async function* () { yield source(text, size); })();
          const consume = async () => {
            const values: string[] = [];
            for await (const entry of rawValues(sources, budget, slurp)) values.push(entry);
            return values;
          };
          if ("maxValueBytes" in limits && "maxInputBytes" in limits) assert.deepEqual(await consume(), [value]);
          else await assert.rejects(consume, { message: `${"maxValueBytes" in limits ? "maxValueBytes" : "maxInputBytes"} limit exceeded` });
        }
      }
    }
  });
}
