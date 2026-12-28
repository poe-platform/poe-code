import assert from "node:assert/strict";
import test from "node:test";
import {decodeEscapeChunk, escapeBytes} from "./escapes.js";

test("external echo preserves uppercase E across byte transfer boundaries", () => {
  for (const external of [false, true]) for (const raw of [false, true]) for (const offset of [0, 1023, 1024]) {
    const source = "a".repeat(offset) + String.raw`\E|\e|\\E|\cignored`;
    const result = escapeBytes(raw ? Buffer.from(source) : source, true, external, undefined, false, external);
    assert.deepEqual(Buffer.from(result.bytes), Buffer.concat([
      Buffer.alloc(offset, 97), Buffer.from(external ? String.raw`\E` : "\x1b"), Buffer.from("|\x1b|\\E|"),
    ]));
    assert.equal(result.stop, true);
  }
});

test("bounded ANSI-C decoding preserves locale rules, truncation and owned output", () => {
  for (const utf8 of [false, true]) {
    const input = Buffer.from(String.raw`\uE9|\7777|a\U80000000tail\c@ignored`);
    const result = decodeEscapeChunk(input, {unicode: utf8, shell: "parameter"});
    assert.equal(result.stop, true);
    assert.equal(result.read, input.length - 7);
    assert.deepEqual(result.warnings, new Uint8Array());
    const expected = Buffer.concat([Buffer.from(utf8 ? "é|" : String.raw`\u00E9|`), Buffer.from([255]), Buffer.from("7|atail")]);
    escapeBytes("overwrite".repeat(1000));
    assert.deepEqual(Buffer.from(result.bytes), expected);
  }
  for (let offset = 1015; offset <= 1025; offset++) {
    const input = Buffer.from("x".repeat(offset) + String.raw`\U7fffffff\x00tail`);
    const chunks: Uint8Array[] = [];
    let read = 0, stop = false;
    while (read < input.length && !stop) {
      const result = decodeEscapeChunk(input.subarray(read), {unicode: true, shell: "parameter"});
      assert.ok(result.read > 0 && result.read <= 1033);
      chunks.push(result.bytes);
      read += result.read;
      stop = result.stop;
    }
    assert.equal(stop, true);
    assert.equal(read, input.length - 4);
    assert.deepEqual(Buffer.concat(chunks), Buffer.concat([Buffer.alloc(offset, 120), Buffer.from([253, 191, 191, 191, 191, 191])]));
  }
});

test("shell escape modes distinguish parameter and quoted control-backslash rules", () => {
  for (const [input, expected] of [
    [String.raw`\c\\n`, [28, 10]],
    [String.raw`\c\\0tail`, [28]],
    [String.raw`\c\\x41`, [28, 65]],
  ] as const) for (const offset of [0, 1023, 1024]) {
    const source = Buffer.from("a".repeat(offset) + input);
    const chunks: Uint8Array[] = [];
    let read = 0;
    while (read < source.length) {
      const decoded = decodeEscapeChunk(source.subarray(read), {unicode: true, shell: "parameter"});
      chunks.push(decoded.bytes);
      read += decoded.read;
      if (decoded.stop) break;
    }
    assert.deepEqual(Buffer.concat(chunks), Buffer.concat([Buffer.alloc(offset, 97), Buffer.from(expected)]));
  }
  const quoted = decodeEscapeChunk(Buffer.from(String.raw`\c\\n`), {shell: "quote"});
  assert.deepEqual(quoted.bytes, Uint8Array.of(28, 110));
});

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
