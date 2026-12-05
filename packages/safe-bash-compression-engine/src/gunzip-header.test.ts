import assert from "node:assert/strict";
import {test} from "node:test";
import {crc32, gzipSync, gunzipSync} from "node:zlib";
import {gunzipMembers} from "./gunzip.js";

for (const flags of [8, 10]) test(`gzip yields during a long optional header with flags ${flags}`, async () => {
  let consumed = 0, closed = false;
  class HeaderBytes extends Uint8Array {
    override subarray(start?: number, end?: number) {
      const bytes = super.subarray(start, end);
      consumed = Math.max(consumed, bytes.byteOffset);
      return bytes;
    }
  }
  const header = new HeaderBytes(32779).fill(120);
  header.set([31, 139, 8, flags, 0, 0, 0, 0, 0, 3]);
  header[header.length - 1] = 0;
  const controller = new AbortController(), reason = {stop: "gzip header"};
  const source = (async function* () { try { yield header; } finally { closed = true; } })();
  const timer = setImmediate(() => controller.abort(reason));
  try {
    await assert.rejects(async () => {
      for await (const chunk of gunzipMembers(source, controller.signal, false, () => {})) {
        assert.fail(`unexpected output: ${chunk.length} bytes`);
      }
    }, error => error === reason);
    assert.ok(consumed <= 16400, `processed ${consumed} header bytes before yielding`);
    assert.equal(closed, true);
  } finally { clearImmediate(timer); }
});

for (const length of [0, 16383, 16384, 65537]) test(`gzip validates native optional-header CRCs with ${length} filename bytes`, async () => {
  const plain = Buffer.from("checksum payload\n"), gzip = gzipSync(plain);
  const fixed = Buffer.from(gzip.subarray(0, 10)); fixed[3] = 30;
  const header = Buffer.concat([fixed, Buffer.from([1, 1]), Buffer.alloc(257, 19), Buffer.alloc(length, 120), Buffer.from([0, 110, 111, 116, 101, 0])]);
  const checksum = Buffer.alloc(2); checksum.writeUInt16LE(crc32(header) & 0xffff);
  const member = Buffer.concat([header, checksum, gzip.subarray(10)]), original = Buffer.from(member);
  assert.deepEqual(gunzipSync(member), plain);
  for (const size of [member.length, 997]) {
    const source = (async function* () { for (let offset = 0; offset < member.length; offset += size) yield member.subarray(offset, offset + size); })();
    const output: Uint8Array[] = [];
    for await (const bytes of gunzipMembers(source, new AbortController().signal, false, () => {})) output.push(bytes);
    assert.deepEqual(Buffer.concat(output), plain);
  }
  assert.deepEqual(member, original);
  member[header.length] = member[header.length]! ^ 1;
  await assert.rejects(async () => {
    const source = (async function* () { yield member; })();
    for await (const bytes of gunzipMembers(source, new AbortController().signal, false, () => {})) {
      assert.fail(`published ${bytes.length} bytes before rejecting the header CRC`);
    }
  }, /header crc mismatch/);
});
