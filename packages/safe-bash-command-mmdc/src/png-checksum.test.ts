import assert from "node:assert/strict";
import { it } from "node:test";
import { crc32 as nativeCrc32, deflateSync } from "node:zlib";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { adler32, adler32Steps, crc32, crc32Steps } from "./png.js";
import { runWork } from "./work.js";

const type = new TextEncoder().encode("IDAT");

for (const length of [0, 1, 5551, 5552, 5553, 16379, 16380, 16381, 16384, 16385, 65535, 65536, 65537, 131073]) {
  it(`matches native CRC32 and zlib Adler32 for ${length} bytes and offset views`, async () => {
    const backing = Uint8Array.from({ length: length + 19 }, (_, i) => i * 37 + 11);
    const data = backing.subarray(7, 7 + length);
    const expectedCrc = nativeCrc32(data, nativeCrc32(type));
    const compressed = deflateSync(data);
    const expectedAdler = compressed.readUInt32BE(compressed.length - 4);
    assert.equal(crc32(type, data), expectedCrc);
    assert.equal(adler32(data), expectedAdler);
    assert.deepEqual(await Promise.all([
      runWork(crc32Steps(type, data)), runWork(adler32Steps(data)),
      runWork(crc32Steps(data, type)), runWork(adler32Steps(type))
    ]), [expectedCrc, expectedAdler, nativeCrc32(type, nativeCrc32(data)), adler32(type)]);
    assert.deepEqual(backing, Uint8Array.from({ length: length + 19 }, (_, i) => i * 37 + 11));
  });
}

for (const kind of ["crc32", "adler32"] as const) {
  it(`${kind} yields before work and at bounded byte intervals`, () => {
    const bytes = new Uint8Array(131073).fill(255);
    const work = kind === "crc32" ? crc32Steps(bytes, bytes) : adler32Steps(bytes);
    assert.deepEqual(work.next(), { done: false, value: undefined });
    let turns = 0;
    while (!work.next().done) turns++;
    assert.ok(turns >= Math.floor(bytes.length * (kind === "crc32" ? 2 : 1) / 16384));
  });

  it(`${kind} observes cancellation between checksum chunks`, async () => {
    const bytes = new Uint8Array(131073).fill(255);
    const work = kind === "crc32" ? crc32Steps(type, bytes) : adler32Steps(bytes);
    const controller = new AbortController();
    const reason = new Error("stop checksum");
    let turns = 0;
    registerYieldCheckpoint(controller.signal, () => {
      if (++turns === 3) controller.abort(reason);
    });
    await assert.rejects(runWork(work, controller.signal), error => error === reason);
    assert.equal(turns, 3);
    assert.equal(work.next().done, true);
  });
}
