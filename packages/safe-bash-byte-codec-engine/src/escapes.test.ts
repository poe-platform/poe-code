import assert from "node:assert/strict";
import test from "node:test";
import {escapeBytes} from "./escapes.js";

test("escape transfers preserve raw bytes and complete escapes at every boundary", () => {
  for (let offset = 1014; offset <= 1035; offset++) {
    const prefix = Buffer.alloc(offset, 255);
    for (const [source, expected] of [
      [String.raw`\U7fffffff`, Buffer.from([253, 191, 191, 191, 191, 191])],
      [String.raw`\ud800`, Buffer.from([237, 160, 128])],
      [String.raw`\0377`, Buffer.from([255])],
      [String.raw`\xFF`, Buffer.from([255])],
      [String.raw`\\c`, Buffer.from(String.raw`\c`)],
      ["\\", Buffer.from("\\")],
    ] as const) {
      const input = Buffer.concat([prefix, Buffer.from(source)]);
      const result = escapeBytes(input, true, true, {utf8: true, missingDigit() {assert.fail("unexpected warning");}});
      assert.deepEqual(Buffer.from(result.bytes), Buffer.concat([prefix, expected]));
      assert.equal(result.stop, false);
      assert.deepEqual(input, Buffer.concat([prefix, Buffer.from(source)]));
    }
    const stopped = escapeBytes(Buffer.concat([prefix, Buffer.from(String.raw`\cTAIL`)]));
    assert.deepEqual(Buffer.from(stopped.bytes), prefix);
    assert.equal(stopped.stop, true);
  }
});

test("warning callbacks can reenter decoding or throw without retaining Wasm results", () => {
  const warnings: string[] = [];
  const source = String.raw`\x|` + "a".repeat(2048) + String.raw`\u|\U|\cignored\x`;
  const result = escapeBytes(source, true, true, {
    utf8: true,
    missingDigit(escape) {
      warnings.push(escape);
      assert.equal(Buffer.from(escapeBytes(String.raw`\x41` + "b".repeat(4096)).bytes).toString(), "A" + "b".repeat(4096));
    },
  });
  assert.deepEqual(warnings, ["x", "u", "U"]);
  assert.equal(result.stop, true);
  assert.equal(Buffer.from(result.bytes).toString(), String.raw`\x|` + "a".repeat(2048) + String.raw`\u|\U|`);
  const thrown = {};
  assert.throws(() => escapeBytes(String.raw`\x`, false, false, {
    utf8: true, missingDigit() {throw thrown;},
  }), error => error === thrown);
  const subsequent = escapeBytes(String.raw`\x41` + "z".repeat(2048));
  assert.equal(Buffer.from(subsequent.bytes).toString(), "A" + "z".repeat(2048));
  assert.deepEqual(escapeBytes(""), {bytes: new Uint8Array(), stop: false});
});
