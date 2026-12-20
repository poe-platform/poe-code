import assert from "node:assert/strict";
import { it } from "node:test";
import { readWavHeader, readWavSourceHeader, readWavStreamHeader } from "./containers/wav-header.js";

function wav(value: Uint8Array) {
  const data = 56 + value.length + value.length % 2;
  const bytes = Buffer.alloc(data + 10);
  for (const [offset, text] of [[0, "RIFF"], [8, "WAVEfmt "], [36, "LIST"], [44, "INFOINAM"], [data, "data"]] as const)
    bytes.write(text, offset);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.writeUInt32LE(data - 44, 40); bytes.writeUInt32LE(value.length, 52);
  bytes.set(value, 56); bytes.writeUInt32LE(2, data + 4);
  return bytes;
}

it("skips INFO text with fixed range reads and preserves odd-byte alignment", async () => {
  for (const length of [256, 257, 32769]) {
    const bytes = wav(new Uint8Array(length));
    let total = 0;
    const header = await readWavSourceHeader({ size: bytes.length, async read(offset, size) {
      assert.ok(offset + size <= 56 || offset >= 56 + length);
      total += size;
      return bytes.subarray(offset, offset + size);
    } }, undefined, false, true, key => { assert.equal(key, "title"); return false; });
    assert.equal(total, 64);
    assert.equal(header.dataSize, 2);
    assert.deepEqual(header.metadata, { title: "" });
  }
});

it("retains full INFO metadata by default for bytes, ranges and streams", async () => {
  const title = "x".repeat(16383) + "é" + "y".repeat(16383);
  const bytes = wav(Buffer.from(title + "\0"));
  const source = { size: bytes.length, async read(offset: number, length: number) { return bytes.subarray(offset, offset + length); } };
  const expected = readWavHeader(bytes);
  assert.equal(expected.metadata?.title, title);
  assert.deepEqual(await readWavSourceHeader(source), expected);
  assert.deepEqual(await readWavSourceHeader(source, undefined, false, true, key => key === "title"), expected);
  const stream = await readWavStreamHeader((async function* () {
    for (let offset = 0; offset < bytes.length; offset += 8192) yield bytes.subarray(offset, offset + 8192);
  })());
  assert.deepEqual(stream.metadata, expected.metadata);
});
