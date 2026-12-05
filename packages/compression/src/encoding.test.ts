import {crc32, gunzipSync, inflateRawSync, inflateSync} from "node:zlib";
import {expect, it} from "vitest";
import {createByteCodec, createCompressionCodec} from "./index.js";

it.each([[263, 17, 0xf3d3d3ed], [65536, 65536, 0x34928564]])(
  "preserves encoding bytes and output ownership with %i/%i-byte windows",
  async (window, chunkSize, expected) => {
    const input = Uint8Array.from({length: 65537}, (_, i) => (i * 17 + Math.floor(i / 7)) % 251);
    let checksum = 0;
    const {codec, CodecReader} = createCompressionCodec();
    const signal = new AbortController().signal;
    for (const [format, mode, decode] of [["raw", "deflate-raw", inflateRawSync], ["zlib", "deflate-zlib", inflateSync], ["gzip", "gzip", gunzipSync]] as const) {
      for (let level = 0; level <= 9; level++) {
        const bytes = createByteCodec({direction: "encode", format, level, chunkSize});
        const synchronous: Uint8Array[] = [];
        try {
          for (let at = 0; at < input.length; at += window) synchronous.push(...bytes.push(input.subarray(at, at + window)));
          synchronous.push(...bytes.push(new Uint8Array(), true));
          expect(bytes.complete).toBe(true);
        } finally { bytes.close(); }
        const reader = new CodecReader((async function* () {
          for (let at = 0; at < input.length; at += window) yield input.subarray(at, at + window);
        })(), signal);
        const asynchronous: Uint8Array[] = [];
        try {
          for await (const chunk of codec(reader, {mode, level, chunkSize}, signal)) asynchronous.push(chunk);
        } finally { await reader.close(); }
        const encoded = Buffer.concat(synchronous);
        expect(Buffer.concat(asynchronous)).toEqual(encoded);
        expect(decode(encoded)).toEqual(Buffer.from(input));
        expect([...synchronous, ...asynchronous].every(chunk => chunk.length <= chunkSize)).toBe(true);
        checksum = crc32(encoded, checksum);
      }
    }
    // Recorded from production Pako before replacing its implementation.
    expect(checksum).toBe(expected);
  }
);

it("keeps invalid compression levels in each caller's existing error contract", async () => {
  const {codec, CodecReader} = createCompressionCodec();
  const signal = new AbortController().signal;
  for (const level of [-2, 10]) {
    expect(() => createByteCodec({direction: "encode", format: "gzip", level})).toThrow("stream error");
    const reader = new CodecReader((async function* () { yield new Uint8Array(); })(), signal);
    try {
      await expect(codec(reader, {mode: "gzip", level}, signal)[Symbol.asyncIterator]().next()).rejects.toMatchObject({code: "invalid-package", message: "stream error"});
    } finally { await reader.close(); }
  }
});
