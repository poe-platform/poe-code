import assert from "node:assert/strict";
import { test } from "node:test";
import { binary, classify } from "./classify.js";

const exclude = new Set(["soft", "tar"]);

test("Latin-1 fallback rejects leading NUL before traversing or materializing the sample", t => {
  const bytes = new Uint8Array(4096).fill(0xe9);
  bytes[0] = 0;
  let visits = 0;
  for (const method of ["every", "some"] as const) {
    const original = bytes[method];
    t.mock.method(bytes, method, (predicate: (value: number, index: number, array: Uint8Array) => unknown) =>
      original.call(bytes, (value, index, array) => {
        visits++;
        return predicate(value, index, array);
      }));
  }
  t.mock.method(bytes, Symbol.iterator, function* () {
    for (let index = 0; index < bytes.length; index++) {
      visits++;
      yield bytes[index]!;
    }
  });
  const conversion = t.mock.method(String, "fromCharCode");
  assert.deepEqual(classify(bytes, true, { exclude }), binary);
  assert.ok(visits <= 4, `visited ${visits} bytes before rejection`);
  assert.equal(conversion.mock.callCount(), 0);
});

test("single-byte text conversion uses bounded scratch and linear visits", t => {
  const fromCharCode = String.fromCharCode;
  let converted = "", largestConversion = 0;
  t.mock.method(String, "fromCharCode", (...codes: number[]) => {
    converted += fromCharCode(...codes);
    largestConversion = Math.max(largestConversion, codes.length);
    return fromCharCode(...codes);
  });
  for (const size of [1025, 32769]) {
    for (const encoding of ["iso-8859-1", "ebcdic"]) {
      const bytes = new Uint8Array(size);
      if (encoding === "iso-8859-1") {
        for (let index = 0; index < size; index++) bytes[index] = 0xa0 + index % 96;
      } else {
        bytes.fill(0x88);
        bytes[size - 1] = 0x15;
      }
      let visits = 0;
      const every = bytes.every;
      t.mock.method(bytes, "every", (predicate: (value: number, index: number, array: Uint8Array) => unknown) =>
        every.call(bytes, (value, index, array) => {
          visits++;
          return predicate(value, index, array);
        }));
      const arrayFrom = Array.from;
      const allocation = t.mock.method(Array, "from", (...args: Parameters<typeof Array.from>) => {
        assert.ok(args[0] !== bytes, "must not expand the sample into a boxed array");
        return arrayFrom(...args);
      });
      converted = "";
      assert.equal(classify(bytes, true, { exclude }).encoding, encoding);
      assert.equal(converted, encoding === "iso-8859-1" ? Buffer.from(bytes).toString("latin1") : "h".repeat(size - 1) + "\n");
      assert.ok(visits <= size * 2, `visited ${visits} bytes for ${size} input bytes`);
      assert.ok(largestConversion <= 8192, `converted ${largestConversion} bytes at once`);
      allocation.mock.restore();
    }
  }
});

test("Latin-1 permits NEL while retaining other control and printable-byte behavior", () => {
  for (let code = 0x7f; code <= 0x9f; code++) {
    if (code === 0x85) continue;
    assert.deepEqual(classify(Uint8Array.of(0xe9, code), true), binary, code.toString(16));
  }
  for (const code of [8, 9, 10, 12, 13, 27, 0x85]) {
    assert.equal(classify(Uint8Array.of(0xe9, code), true).encoding, "iso-8859-1");
  }
  const printable = Uint8Array.from({ length: 96 }, (_, index) => 0xa0 + index);
  assert.equal(classify(printable, true).encoding, "iso-8859-1");
  assert.equal(classify(printable, false).encoding, "iso-8859-1");
});

test("Unicode decoding and incomplete samples keep precedence over Latin-1", () => {
  assert.equal(classify(Uint8Array.of(0xc3, 0xa9), true).encoding, "utf-8");
  for (const bytes of [Uint8Array.of(0xff, 0xfe, 0xe9, 0), Uint8Array.of(0xfe, 0xff, 0, 0xe9)]) {
    assert.ok(classify(bytes, true).encoding.startsWith("utf-16"));
    assert.deepEqual(classify(bytes.subarray(0, -1), true), binary);
  }
  assert.equal(classify(Uint8Array.of(0x61, 0xe9), true).encoding, "iso-8859-1");
  assert.equal(classify(Uint8Array.of(0x61, 0xe9), false).encoding, "utf-8");
  assert.deepEqual(classify(Uint8Array.of(0xe9), false), { ...binary, description: "very short file (no magic)" });
});
