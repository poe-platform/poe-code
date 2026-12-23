import assert from "node:assert/strict";
import {it} from "node:test";
import {encodedTextEncoder} from "./encoded-text.js";

for (const [options, text, encoding] of [
  ["UTF8,CRLF", "\uFEFFa€\r\nb\r\nc\r\n", "utf8"],
  ["UNICODE,CR", "\uFEFFa€\rb\rc\r", "utf16le"],
  ["MS_1252,LF", "a\x80\nb\nc\n", "latin1"]
] as const) it(`keeps split UTF-8 and CRLF sequences and one signature (${options})`, () => {
  const source = new TextEncoder().encode("\uFEFFa€\r\nb\rc\n"), encode = encodedTextEncoder(options);
  const chunks = [...source].map((_, index) => encode(source.subarray(index, index + 1), index + 1 < source.length));
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(text, encoding));
});
