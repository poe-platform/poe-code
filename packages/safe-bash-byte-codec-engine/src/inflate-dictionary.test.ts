import assert from "node:assert/strict";
import {test} from "node:test";
import {RustInflater} from "./index.js";

// Recorded Node zlib output for "aaaaa", using the dictionary "a".
const encoded = Buffer.from("78bb006200624b04010005b401e6", "hex");
const dictionary = Uint8Array.of(97);

for (const bits of [15, 47]) {
  test(`resumes ${bits} framing after requesting a preset dictionary`, () => {
    const inflater = new RustInflater(bits);
    const output = new Uint8Array(16).fill(255);
    try {
      const header = inflater.push(encoded.subarray(0, 3), output);
      assert.deepEqual(header, {read: 3, written: 0, status: 0, message: ""});
      const request = inflater.push(encoded.subarray(3), output);
      assert.deepEqual(request, {read: 3, written: 0, status: 2, message: "", dictionaryId: 0x00620062});
      assert.deepEqual(output, new Uint8Array(16).fill(255));
      assert.equal(inflater.setDictionary(Uint8Array.of(98)), -3);
      assert.deepEqual(inflater.push(encoded.subarray(6), output), {
        read: 0, written: 0, status: 2, message: "", dictionaryId: 0x00620062,
      });
      assert.equal(inflater.setDictionary(dictionary), 0);
      const suffix = Buffer.concat([encoded.subarray(6), Buffer.from("unread")]);
      assert.deepEqual(inflater.push(suffix, output), {read: encoded.length - 6, written: 5, status: 1, message: ""});
      assert.equal(Buffer.from(output.subarray(0, 5)).toString(), "aaaaa");
      assert.deepEqual(output.subarray(5), new Uint8Array(11).fill(255));
      assert.deepEqual(dictionary, Uint8Array.of(97));
      assert.equal(inflater.gzip, false);

      inflater.reset();
      assert.deepEqual(inflater.push(encoded, output), {
        read: 6, written: 0, status: 2, message: "", dictionaryId: 0x00620062,
      });
      inflater.reset();
      // Recorded zlib stream for "aaaaa" without a dictionary.
      const plain = Buffer.from("789c4b4c04020005b401e6", "hex");
      assert.deepEqual(inflater.push(plain, output), {read: plain.length, written: 5, status: 1, message: ""});
      assert.equal(Buffer.from(output.subarray(0, 5)).toString(), "aaaaa");
    } finally { inflater.close(); }
    assert.throws(() => inflater.setDictionary(dictionary), /closed/);
  });
}

test("loads raw inflate history and validates bounded dictionary transfers", () => {
  const inflater = new RustInflater(-15);
  try {
    assert.throws(() => inflater.setDictionary(new Uint16Array(1) as unknown as Uint8Array), TypeError);
    assert.throws(() => inflater.setDictionary(new Uint8Array(65537)), RangeError);
    assert.equal(inflater.setDictionary(new Uint8Array(65536).fill(97)), 0);
    const output = new Uint8Array(5);
    assert.deepEqual(inflater.push(Buffer.from("4b040100", "hex"), output), {read: 4, written: 5, status: 1, message: ""});
    assert.equal(Buffer.from(output).toString(), "aaaaa");
  } finally { inflater.close(); }
});

test("preserves unsigned dictionary identifiers and copies accepted history", () => {
  const inflater = new RustInflater(15);
  // Recorded zlib output with a dictionary of 256 ASCII 'a' bytes.
  const input = Buffer.from("78bbb450610103030005b401e6", "hex");
  const history = new Uint8Array(256).fill(97);
  const output = new Uint8Array(5);
  try {
    assert.equal(inflater.setDictionary(history), -2);
    assert.deepEqual(inflater.push(input, output), {
      read: 6, written: 0, status: 2, message: "", dictionaryId: 0xb4506101,
    });
    assert.equal(inflater.setDictionary(history), 0);
    history.fill(98);
    assert.deepEqual(inflater.push(input.subarray(6), output), {
      read: input.length - 6, written: 5, status: 1, message: "",
    });
    assert.equal(Buffer.from(output).toString(), "aaaaa");
  } finally { inflater.close(); }
});
