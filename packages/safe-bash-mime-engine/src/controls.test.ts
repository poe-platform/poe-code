import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// Compact recorded file/libmagic 5.45 cases; format descriptions retain this engine's contract.
test("classification exclusions skip their stages and preserve neighboring checks", () => {
  const bytes = new TextEncoder().encode('{"a":1}\n');
  assert.equal(classify(bytes, true, { exclude: new Set(["json"]) }).description, "ASCII text");
  assert.equal(classify(bytes, true, { exclude: new Set(["text"]) }).description, "JSON text data");
  assert.equal(classify(bytes, true, { exclude: new Set(["json", "text"]) }).description, "data");
  assert.equal(classify(bytes, true).mime, "application/json");
  assert.equal(classify(new TextEncoder().encode("%PDF-1.7\n"), true, { exclude: new Set(["soft"]) }).mime, "text/plain");
  assert.equal(classify(new TextEncoder().encode("a,b\n1,2\n"), true, { exclude: new Set(["csv"]) }).mime, "text/plain");
  assert.equal(classify(bytes, true, { exclude: new Set(["encoding"]) }).encoding, "binary");
});

// Recorded file/libmagic 5.45 MIME results for "hello\n".
for (const [excluded, mime, encoding] of [
  [["text"], "application/octet-stream", "us-ascii"],
  [["ascii"], "application/octet-stream", "us-ascii"],
  [["encoding"], "text/plain", "binary"],
  [["text", "encoding"], "application/octet-stream", "binary"],
  [["ascii", "encoding"], "application/octet-stream", "binary"],
] as const) {
  test(`MIME exclusions independently control text type and encoding: ${excluded.join(", ")}`, () => {
    for (const keepGoing of [false, true]) {
      assert.deepEqual(classify(Buffer.from("hello\n"), true, { exclude: new Set(excluded), keepGoing }), {
        description: mime === "text/plain" ? "ASCII text" : "data", mime, encoding,
      });
    }
  });
}

test("excluded text retains detected encoding within inspection limits", () => {
  for (const name of ["text", "ascii"]) {
    const exclude = new Set([name]);
    const bytes = Buffer.from("helloé\n");
    assert.equal(classify(bytes, true, { exclude }).encoding, "utf-8");
    assert.equal(classify(bytes, true, { exclude, parameters: { encoding: 4 } }).encoding, "us-ascii");
    assert.equal(classify(bytes, true, { exclude, parameters: { bytes: 4 } }).encoding, "us-ascii");
    assert.equal(classify(Buffer.from([0, 1, 2]), true, { exclude }).encoding, "binary");
  }
});

test("keep-going returns JSON and text matches with the reference separator", () => {
  const bytes = new TextEncoder().encode('{"a":1}\n');
  assert.deepEqual(classify(bytes, true, { keepGoing: true }), {
    description: "JSON text data\n- , ASCII text", mime: "application/json\n- text/plain", encoding: "us-ascii",
  });
  assert.equal(classify(new TextEncoder().encode("hello\n"), true, { keepGoing: true }).description, "ASCII text");
});

test("encoding and regex parameters bound text inspection", () => {
  const bytes = new TextEncoder().encode("hello\n");
  assert.equal(classify(bytes, true, { parameters: { encoding: 4 } }).description, "ASCII text, with no line terminators");
  const source = new TextEncoder().encode("#include <stdio.h>\n");
  assert.equal(classify(source, true, { parameters: { regex: 2 } }).mime, "text/plain");
  assert.equal(classify(source, true).mime, "text/x-c");
});

test("ELF parameters suppress tables beyond their caps without losing the header", () => {
  const bytes = Buffer.alloc(192);
  bytes.set([127, 69, 76, 70, 2, 1, 1]);
  bytes.writeUInt16LE(2, 16); bytes.writeUInt32LE(1, 20);
  bytes.writeBigUInt64LE(64n, 32); bytes.writeUInt16LE(56, 54); bytes.writeUInt16LE(1, 56);
  bytes.writeUInt32LE(2, 64);
  bytes.writeBigUInt64LE(128n, 40); bytes.writeUInt16LE(64, 58); bytes.writeUInt16LE(1, 60);
  bytes.writeUInt32LE(2, 132); bytes.writeBigUInt64LE(100n, 160);
  assert.match(classify(bytes, true).description, /dynamically linked, not stripped/);
  assert.doesNotMatch(classify(bytes, true, { parameters: { elf_phnum: 0, elf_shnum: 0 } }).description, /linked|stripped/);
  assert.doesNotMatch(classify(bytes, true, { exclude: new Set(["elf"]) }).description, /linked|stripped/);
  assert.match(classify(bytes, true, { parameters: { elf_shsize: 99 } }).description, /, stripped$/);
});
