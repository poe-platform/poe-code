import assert from "node:assert/strict";
import test from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { gunzipMembers } from "./gunzip.js";

const payload = Buffer.from("first\n");
function member(descriptor: boolean): Buffer {
  const compressed = deflateRawSync(payload);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(descriptor ? 8 : 0, 6);
  header.writeUInt16LE(8, 8);
  const fields = Buffer.alloc(12);
  fields.writeUInt32LE(crc32(payload));
  fields.writeUInt32LE(compressed.length, 4);
  fields.writeUInt32LE(payload.length, 8);
  if (!descriptor) fields.copy(header, 14);
  return Buffer.concat([header, compressed, ...(descriptor ? [Buffer.from("504b0708", "hex"), fields] : [])]);
}

// GNU gzip 1.12: one entry succeeds; another local header diagnoses extra entries.
for (const descriptor of [false, true]) {
  for (const entries of [1, 2]) test(`ZIP detects ${entries} entries with descriptor=${descriptor}`, async () => {
    const bytes = Buffer.concat([...Array.from({ length: entries }, () => member(descriptor)), Buffer.from("504b0102", "hex")]);
    for (const chunkSize of [1, bytes.length]) {
      const output: Uint8Array[] = [];
      let closed = false;
      const source = (async function* () {
        try { for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize); }
        finally { closed = true; }
      })();
      const decode = async () => {
        for await (const chunk of gunzipMembers(source, new AbortController().signal, false, () => assert.fail("unexpected trailing garbage"))) output.push(chunk);
      };
      if (entries === 2) await assert.rejects(decode, { message: "has more than one entry" });
      else await decode();
      assert.deepEqual(Buffer.concat(output), payload);
      assert.equal(closed, true);
    }
  });
}
