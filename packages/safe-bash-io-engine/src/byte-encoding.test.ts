import assert from "node:assert/strict";
import test from "node:test";
import { decodeBytes, encodeBytes, indexOfBytes, writeEncodedBytes } from "./byte-encoding.js";

test("Base64 input matches Node's permissive raw-byte decoding", () => {
  const inputs = ["", "A", "AA", "AAA", "AAAA", "Zg==ignored", "=Zg", "Z=g", " Z!m\n9\tv? ", "-_8=", "\xffZg\0"];
  for (const length of [49151, 49152, 49153, 65537, 131073]) {
    const bytes = Buffer.from(Uint8Array.from({ length }, (_, index) => index * 197 + 11));
    inputs.push(bytes.toString("base64"), bytes.toString("base64url"));
  }
  for (const input of inputs) for (const encoding of ["base64", "base64url"] as const) {
    const expected = Buffer.from(input, encoding);
    assert.deepEqual(encodeBytes(input, encoding), new Uint8Array(expected), `${encoding}: ${input.slice(0, 32)}`);
    const target = new Uint8Array(7).fill(99);
    const written = writeEncodedBytes(target, input, 1, 3, encoding);
    assert.equal(written, Math.min(3, expected.length));
    assert.deepEqual(target, Uint8Array.of(99, ...expected.subarray(0, 3), ...new Uint8Array(6 - written).fill(99)));
  }
});

test("Base64 Unicode input decodes the low byte of each UTF-16 code unit", () => {
  // Node's Unicode handling varies by version; these raw-byte results are our contract.
  const cases = [
    { input: "\u015a\u0167", expected: [102] },
    { input: "\u013dZg", expected: [] },
    { input: "\ud85a\udc67", expected: [102] },
    { input: "\u015a\u016d9v", expected: [102, 111, 111] },
    { input: "\u012d\u015f8=", expected: [251, 255] }
  ];
  for (const { input, expected } of cases) for (const encoding of ["base64", "base64url"] as const) {
    assert.deepEqual(encodeBytes(input, encoding), Uint8Array.from(expected));
    for (const length of [0, 1, 2, 3]) {
      const target = new Uint8Array(5).fill(99);
      const written = writeEncodedBytes(target, input, 1, length, encoding);
      assert.equal(written, Math.min(length, expected.length));
      assert.deepEqual(target, Uint8Array.of(99, ...expected.slice(0, length), ...new Uint8Array(4 - written).fill(99)));
    }
  }
});

test("Base64 output matches Node across padding and codec transfer boundaries", () => {
  for (const length of [0, 1, 2, 3, 255, 49151, 49152, 49153, 65537, 131073]) {
    const bytes = Uint8Array.from({ length }, (_, index) => index * 197 + 11);
    for (const encoding of ["base64", "base64url"] as const) {
      assert.equal(decodeBytes(bytes, encoding), Buffer.from(bytes).toString(encoding));
    }
  }
});

test("Base64 output respects byte views and caller ranges without mutating input", () => {
  const original = Uint8Array.of(17, 0, 1, 254, 255, 33);
  const bytes = original.subarray(1, 5);
  for (const [start, end] of [[0, 4], [1, 3], [2, 2], [3, 1], [-1, 2], [0, 99]]) {
    for (const encoding of ["base64", "base64url"] as const) {
      assert.equal(
        decodeBytes(bytes, encoding.toUpperCase(), start, end),
        Buffer.from(bytes).toString(encoding, start, end)
      );
    }
  }
  assert.deepEqual(original, Uint8Array.of(17, 0, 1, 254, 255, 33));
});


test("Latin-1 aliases write low UTF-16 bytes directly into destination views", (t) => {
  const text = "α\0éÿ\u0081\u0092𝄞a";
  for (const encoding of ["LATIN1", "binary", "ASCII"]) {
    for (const [offset, length] of [[0, 0], [0, 20], [4, 3], [18, 20], [20, 2]] as const) {
      const backing = new Uint8Array(24).fill(123);
      const target = backing.subarray(2, 22);
      const subarray = t.mock.method(target, "subarray");
      const count = Math.min(text.length, length, target.length - offset);
      assert.equal(writeEncodedBytes(target, text, offset, length, encoding), count);
      assert.equal(subarray.mock.callCount(), 0);
      const expected = new Uint8Array(24).fill(123);
      for (let i = 0; i < count; i++) expected[2 + offset + i] = text.charCodeAt(i) & 255;
      assert.deepEqual(backing, expected);
    }
    const target = new Uint8Array(4);
    assert.equal(writeEncodedBytes(target, text, 1, encoding), 3);
    assert.deepEqual(target, Uint8Array.of(0, 177, 0, 233));
  }
});

test("Latin-1 writes retain subarray coercion for unusual offsets and lengths", () => {
  const text = "α\0éÿ\u0081\u0092𝄞a";
  for (const offset of [-4, 0, 4, 20, 23, 0.25, NaN, Infinity, -Infinity]) {
    for (const length of [-3, 0, 4, 21, 30, 2.5, NaN, Infinity, -Infinity]) {
      for (const encoding of ["ASCII", "binary", "latin1"]) {
        const actual = new Uint8Array(20).fill(123);
        const expected = actual.slice();
        const target = expected.subarray(offset, offset + length);
        const count = Math.min(target.length, text.length);
        for (let i = 0; i < count; i++) target[i] = text.charCodeAt(i) & 255;
        assert.equal(writeEncodedBytes(actual, text, offset, length, encoding), count);
        assert.deepEqual(actual, expected);
      }
    }
  }
});

test("UTF-16 writes preserve complete code units and surrounding bytes", () => {
  // Recorded with Node 22.22.0 Buffer.write into a six-byte destination view.
  const cases = [
    { text: "abc", offset: 1, length: 0, output: [] },
    { text: "abc", offset: 1, length: 1, output: [] },
    { text: "abc", offset: 1, length: 2, output: [97, 0] },
    { text: "abc", offset: 1, length: 3, output: [97, 0] },
    { text: "abc", offset: 1, length: 4, output: [97, 0, 98, 0] },
    { text: "abc", offset: 1, length: 5, output: [97, 0, 98, 0] },
    { text: "abc", offset: 0, length: 6, output: [97, 0, 98, 0, 99, 0] },
    { text: "abc", offset: 4, length: 6, output: [97, 0] },
    { text: "abc", offset: 5, length: 6, output: [] },
    { text: "abc", offset: 6, length: 6, output: [] },
    { text: "", offset: 1, length: 5, output: [] },
    { text: "a", offset: 1, length: 5, output: [97, 0] },
    { text: "é水z", offset: 1, length: 3, output: [233, 0] },
    { text: "𝄞z", offset: 1, length: 3, output: [52, 216] },
    { text: "𝄞z", offset: 1, length: 5, output: [52, 216, 30, 221] },
    { text: "\udc00z", offset: 1, length: 3, output: [0, 220] },
    { text: "!é水z?".slice(1, -1), offset: 1, length: 5, output: [233, 0, 52, 108] }
  ];
  for (const { text, offset, length, output } of cases) {
    const backing = new Uint8Array(10).fill(17);
    const expected = backing.slice();
    expected.set(output, 2 + offset);
    assert.equal(writeEncodedBytes(backing.subarray(2, 8), text, offset, length, "utf16le"), output.length);
    assert.deepEqual(backing, expected);
  }
});

test("UTF-16 aliases align explicit and remaining destination allowances", () => {
  for (const encoding of ["UTF16LE", "utf-16le", "UCS2", "ucs-2"]) {
    for (const length of [3, encoding]) {
      const target = new Uint8Array(4).fill(17);
      assert.equal(writeEncodedBytes(target, "éz", 1, length, encoding), 2);
      assert.deepEqual(target, Uint8Array.of(17, 233, 0, 17));
    }
  }
});

test("Latin-1 decoding preserves C1 bytes and caller ranges", () => {
  const bytes = Uint8Array.of(17, 0, 128, 159, 255, 33).subarray(1, 5);
  for (const encoding of ["LATIN1", "binary"]) {
    assert.equal(decodeBytes(bytes, encoding), "\0\u0080\u009fÿ");
    assert.equal(decodeBytes(bytes, encoding, 1, 3), "\u0080\u009f");
  }
});

test("hex output preserves leading zeros and byte ranges", () => {
  const bytes = Uint8Array.from({ length: 65538 }, (_, i) => i - 1);
  assert.equal(decodeBytes(bytes, "hex", 1, 65537), Buffer.from(bytes).toString("hex", 1, 65537));
});

test("hex input stops at incomplete pairs and reads each code unit's low byte", () => {
  for (const text of ["aBcd0", "00ff!a", "1x23", "\u0141\u0131", "a".repeat(8192) + "zz"]) {
    assert.deepEqual(encodeBytes(text, "hex"), new Uint8Array(Buffer.from(text, "hex")));
  }
});

test("bounded hex writes stop at invalid pairs or the destination limit", () => {
  for (const text of ["a", "00ff1", "ab!012", "Ā1Ａf", "ff".repeat(65536)]) {
    const actual = new Uint8Array(6).fill(42);
    const expected = Buffer.from(actual);
    assert.equal(writeEncodedBytes(actual, text, 1, 3, "HEX"), expected.write(text, 1, 3, "hex"));
    assert.deepEqual(actual, new Uint8Array(expected));
  }
});

test("byte search handles overlapping candidates and bounded starts", () => {
  const bytes = Uint8Array.of(9, 1, 1, 1, 2, 1, 9).subarray(1, 6);
  const needle = Uint8Array.of(1, 1, 2);
  assert.equal(indexOfBytes(bytes, needle, -1), 1);
  assert.equal(indexOfBytes(bytes, needle, 2), -1);
  assert.equal(indexOfBytes(bytes, needle, 0.5), -1);
  assert.equal(indexOfBytes(bytes, new Uint8Array(), 5), 5);
  assert.equal(indexOfBytes(bytes, new Uint8Array(), 6), -1);
  assert.equal(indexOfBytes(bytes, Uint8Array.of(9)), -1);
});
