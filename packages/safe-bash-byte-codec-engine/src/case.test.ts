import assert from "node:assert/strict";
import test from "node:test";
import { convertCaseCharacter, convertCaseChunk } from "./case.js";

test("simple casing keeps one character and respects byte locales", () => {
  for (const [input, upper, lower] of [["ß", "ß", "ß"], ["İ", "İ", "i"], ["Σ", "Σ", "σ"], ["ᾀ", "ᾈ", "ᾀ"], ["ᾳ", "ᾼ", "ᾳ"], ["𐐨", "𐐀", "𐐨"]]) {
    assert.equal(convertCaseCharacter(input!, true, true), upper);
    assert.equal(convertCaseCharacter(input!, false, true), lower);
    assert.equal(convertCaseCharacter(input!, true, false), input);
  }
});

test("bounded case conversion preserves invalid bytes and whole UTF-8 units", () => {
  for (let offset = 1020; offset < 1028; offset++) {
    const prefix = "a".repeat(offset);
    const input = Buffer.concat([Buffer.from(prefix + "ᾀ𐐨ȿ"), Buffer.from([255, 195])]);
    const chunks: Uint8Array[] = [];
    for (let position = 0; position < input.length;) {
      const result = convertCaseChunk(input.subarray(position), true, true);
      assert.ok(result.read > 0 && result.read <= 1027);
      chunks.push(result.bytes);
      position += result.read;
    }
    assert.deepEqual(Buffer.concat(chunks), Buffer.concat([Buffer.from(prefix.toUpperCase() + "ᾈ𐐀Ȿ"), Buffer.from([255, 195])]));
  }
  const first = convertCaseChunk(Buffer.from("éabc"), true, true, true);
  assert.equal(first.read, 2);
  assert.equal(Buffer.from(first.bytes).toString(), "É");
  convertCaseChunk(Buffer.from("other"), true, true);
  assert.equal(Buffer.from(first.bytes).toString(), "É", "output remains owned after another call");
});
