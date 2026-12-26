import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.js";

test("one-byte samples use the very short binary fallback", () => {
  for (const complete of [false, true]) {
    for (const options of [{}, { keepGoing: true }, { exclude: new Set(["soft"]) }]) {
      for (let byte = 0; byte <= 255; byte++) {
        assert.deepEqual(classify(Uint8Array.of(byte), complete, options), {
          description: "very short file (no magic)",
          mime: "application/octet-stream",
          encoding: "binary",
        });
      }
    }
  }
});

test("very short fallback preserves empty files and multi-byte printable text", () => {
  assert.equal(classify(new Uint8Array(), true).description, "empty");
  assert.equal(classify(new Uint8Array(), false).description, "data");
  for (const complete of [false, true]) {
    assert.deepEqual(classify(Buffer.from("ab"), complete), {
      description: "ASCII text, with no line terminators",
      mime: "text/plain",
      encoding: "us-ascii",
    });
  }
  assert.equal(classify(Buffer.from("ab"), true, { parameters: { bytes: 1 } }).description, "very short file (no magic)");
  assert.equal(classify(Buffer.from("ab"), true, { parameters: { encoding: 1 } }).description, "ASCII text, with no line terminators");
});

test("SVG recognition preserves text encoding and XML precedence", () => {
  for (const text of ['<svg/>', '<?xml version="1.0"?>\n<svg>雪</svg>']) {
    const result = classify(Buffer.from(text), true);
    assert.equal(result.mime, "image/svg+xml");
    assert.equal(result.encoding, text.includes("雪") ? "utf-8" : "us-ascii");
  }
  for (const text of ["<svgish/>", "<svg", "text <svg/>", "<!-- <svg/> -->"]) {
    assert.equal(classify(Buffer.from(text), true).mime, "text/plain");
  }
  assert.equal(classify(Buffer.from('<?xml version="1.0"?><root/>'), true).mime, "text/xml");
  assert.equal(classify(Buffer.from("<svg/>\0"), true).mime, "application/octet-stream");
});

test("truncated ELF signatures retain only the metadata present in the sample", () => {
  const bytes = Buffer.alloc(64);
  bytes.set([127, 69, 76, 70, 2, 1, 1]);
  bytes.writeUInt16LE(2, 16); bytes.writeUInt16LE(62, 18); bytes.writeUInt32LE(1, 20);
  bytes.writeUInt16LE(64, 52);
  for (const complete of [false, true]) {
    for (let length = 4; length < 18; length++) {
      assert.deepEqual(classify(bytes.subarray(0, length), complete), {
        description: "ELF" + (length >= 5 ? " 64-bit" : "") + (length >= 6 ? " LSB" : "") + (length >= 8 ? " (SYSV)" : ""),
        mime: length === 4 ? "text/plain" : "application/octet-stream",
        encoding: length === 4 ? "ebcdic" : "binary",
      });
    }
    assert.deepEqual(classify(bytes, complete), {
      description: "ELF 64-bit LSB executable, x86-64, version 1 (SYSV)",
      mime: "application/x-executable", encoding: "binary",
    });
  }
  for (let length = 0; length < 4; length++) assert.doesNotMatch(classify(bytes.subarray(0, length), true).description, /^ELF/u);
  assert.doesNotMatch(classify(bytes.subarray(0, 4), true, { exclude: new Set(["soft"]) }).description, /^ELF/u);
});

test("short ELF headers retain type, word size and byte order", () => {
  for (const wordSize of [1, 2]) {
    for (const byteOrder of [1, 2]) {
      for (const [type, mime] of [[1, "application/x-object"], [2, "application/x-executable"], [3, "application/x-sharedlib"]] as const) {
        const bytes = Buffer.alloc(18);
        bytes.set([127, 69, 76, 70, wordSize, byteOrder, 1]);
        if (byteOrder === 1) bytes.writeUInt16LE(type, 16);
        else bytes.writeUInt16BE(type, 16);
        assert.equal(classify(bytes, true).mime, mime);
        assert.equal(classify(bytes.subarray(0, 17), true).mime, "application/octet-stream");
      }
    }
  }
});

test("RAR versions share the registered MIME type and require complete signatures", () => {
  for (const hex of ["526172211a0700", "526172211a070100"]) {
    const bytes = Buffer.from(hex, "hex");
    assert.equal(classify(bytes, true).mime, "application/vnd.rar");
    assert.notEqual(classify(bytes.subarray(0, -1), true).mime, "application/vnd.rar");
  }
});

test("RIFF subtypes and ISO media brands do not become WAV or MP4 indiscriminately", () => {
  for (const subtype of ["AVIX", "WEBX"]) {
    const bytes = Buffer.from("RIFF\x24\0\0\0" + subtype + "fmt ");
    assert.equal(classify(bytes, true).mime, "application/octet-stream");
  }
  for (const brand of ["mif3", "M4A!", "qt !", "xxxx"]) {
    const bytes = Buffer.from("\0\0\0\x18ftyp" + brand + "\0\0\0\0mp42isom");
    assert.equal(classify(bytes, true).mime, "application/octet-stream");
  }
});
