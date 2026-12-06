import assert from "node:assert/strict";
import test from "node:test";
import { escapeBytes } from "./internal.js";

test("escape decoding preserves command dialects, raw bytes and ordered diagnostics", () => {
  for (const raw of [false, true]) for (const utf8 of [false, true]) {
    const warnings: string[] = [];
    const options = {utf8, missingDigit: (escape: string) => {warnings.push(escape);}};
    const source = String.raw`\1|\01|\\c|\ud800|\U00110000|\x|\u|\U|\U80000000`;
    const decoded = escapeBytes(raw ? Buffer.from(source) : source, true, true, options);
    const expected = Buffer.concat([Buffer.from([1, 124, 1, 124, 92, 99, 124]),
      utf8 ? Buffer.from([237, 160, 128, 124, 244, 144, 128, 128]) : Buffer.from(String.raw`\uD800|\U00110000`),
      Buffer.from(String.raw`|\x|\u|\U|`)]);
    assert.deepEqual(Buffer.from(decoded.bytes), expected);
    assert.equal(decoded.stop, false);
    assert.deepEqual(warnings, ["x", "u", "U"]);
    assert.deepEqual(escapeBytes(raw ? Buffer.from(String.raw`a\cTAIL`) : String.raw`a\cTAIL`, true, false, options), {bytes: Uint8Array.of(97), stop: true});
  }
  assert.equal(Buffer.from(escapeBytes(String.raw`\1|\01`, true).bytes).toString("hex"), "5c317c01");
  assert.equal(Buffer.from(escapeBytes(String.raw`\uE9`).bytes).toString(), String.raw`\uE9`);
  const source = Uint8Array.of(255, 92, 120, 52, 49, 195);
  assert.deepEqual(escapeBytes(source).bytes, Uint8Array.of(255, 65, 195));
});
