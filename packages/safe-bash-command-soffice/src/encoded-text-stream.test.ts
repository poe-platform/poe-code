import assert from "node:assert/strict";
import {it} from "node:test";
import {encodedTextEncoder, localeTextEncoder} from "./encoded-text.js";

for (const [options, text, encoding] of [
  ["UTF8,CRLF", "\uFEFFa€\r\nb\r\nc\r\n", "utf8"],
  ["UNICODE,CR", "\uFEFFa€\rb\rc\r", "utf16le"],
  ["MS_1252,LF", "a\x80\nb\nc\n", "latin1"]
] as const) it(`keeps split UTF-8 and CRLF sequences and one signature (${options})`, () => {
  const source = new TextEncoder().encode("\uFEFFa€\r\nb\rc\n"), encode = encodedTextEncoder(options);
  const chunks = [...source].map((_, index) => encode(source.subarray(index, index + 1), index + 1 < source.length));
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(text, encoding));
});

for (const locale of ["C", "POSIX"]) it(`keeps Latin-1 and Writer punctuation across split UTF-8 chunks (${locale})`, () => {
  // Latin-1 contract: preserve representable bytes, substitute only the eight
  // verified Writer punctuation characters, and keep other missing glyphs as ?.
  const source = new TextEncoder().encode("\uFEFFé©ÿ ‐‑–—‘’“” …−€中😀\r\n"), encode = localeTextEncoder({ LC_ALL: locale })!;
  const chunks = [...source].map((_, index) => encode(source.subarray(index, index + 1), true));
  chunks.push(encode(new Uint8Array(), false));
  assert.deepEqual(Buffer.concat(chunks), Buffer.from("e9a9ff202d2d2d2d27272222203f3f3f3f3f0a", "hex"));
});
