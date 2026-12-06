import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {quoteBytes} from "./quote.js";

const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
const cases = JSON.parse(readFileSync(new URL("../tests/quote.json", import.meta.url), "utf8")) as
  {hex: string; unicode: boolean; diagnostic: string; shell: string; filename: string}[];
for (const entry of cases) for (const style of [false, true, "filename"] as const) {
  const mode = style === "filename" ? "filename" : style ? "shell" : "diagnostic";
  test(`GNU ${mode} quoting: ${entry.hex}, unicode=${entry.unicode}`, () => {
    assert.equal(decoder.decode(quoteBytes(Buffer.from(entry.hex, "hex"), style, entry.unicode)), entry[mode]);
  });
}

test("quoting retains the fixed Unicode profile and input across Wasm memory growth", () => {
  const bytes = new TextEncoder().encode("é".repeat(100_000) + "’");
  assert.equal(decoder.decode(quoteBytes(bytes, false, true)), "‘" + "é".repeat(100_000) + "\\’’");
  assert.equal(decoder.decode(quoteBytes(new Uint8Array([0]), false)), "'\\000'");
  assert.equal(decoder.decode(quoteBytes(new TextEncoder().encode("🫠"), false, true)), "‘\\360\\237\\253\\240’");
  assert.equal(bytes[0], 0xc3);
  assert.equal(decoder.decode(quoteBytes(new Uint8Array([0xff]), true)), "''$'\\377'");
});
