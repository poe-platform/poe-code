import assert from "node:assert/strict";
import test from "node:test";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { readZipArchive, makeZipEntry, writeZipArchive, updateZipExtras } from "./zip-format.js";

const limits = settings({});
const signal = new AbortController().signal;
const encoded = "UEsDBBQAAAAAAFxkml0gMDo2BgAAAAYAAAAKACQAcmVwb3J0LnR4dAoAIAAAAAAAAQAYALDEf8ZHF9oBsI4aAkgX2gEAAAAAAAAAAGhlbGxvClBLAQIUAxQAAAAAAFxkml0gMDo2BgAAAAYAAAAKACQAAAAAAAAAAACkgQAAAAByZXBvcnQudHh0CgAgAAAAAAABABgAsMR/xkcX2gGwjhoCSBfaAQAAAAAAAAAAUEsFBgAAAAABAAEAXAAAAFIAAAAAAA==";

async function original() {
  return (await readZipArchive(new Uint8Array(Buffer.from(encoded, "base64")), limits, signal)).entries[0]!;
}

async function replacement(modified: Date, accessed?: Date) {
  return makeZipEntry("report.txt", new TextEncoder().encode("updated\n"), {
    modified, ...(accessed === undefined ? {} : { accessed }), mode: 0o100644, directory: false, symlink: false,
  }, limits, signal, 0);
}

for (const timestamp of ["2026-12-26T12:34:56Z", "2040-12-26T12:34:56Z"]) {
  test(`ZIP refreshes retained NTFS timestamps for ${timestamp}`, async () => {
    const previous = await original();
    const modified = new Date(timestamp);
    const accessed = new Date(modified.getTime() + 1234);
    const fresh = await replacement(modified, accessed);
    const updated = updateZipExtras(fresh, previous, "all", limits);
    const wire = await writeZipArchive({ entries: [updated], comment: new Uint8Array() }, limits, signal);
    const result = (await readZipArchive(wire, limits, signal)).entries[0]!;
    assert.equal(result.modified.getTime(), modified.getTime());
    assert.deepEqual(result.data, fresh.data);
    for (const extra of [result.localExtra!, result.centralExtra!]) {
      const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
      let found = false;
      for (let offset = 0; offset < extra.length; offset += 4 + view.getUint16(offset + 2, true)) {
        if (view.getUint16(offset, true) !== 0x000a) continue;
        found = true;
        for (const [index, expected] of [modified, accessed].entries()) {
          const retained = Number(view.getBigUint64(offset + 12 + index * 8, true) / 10000n - 11644473600000n);
          assert.equal(retained, expected.getTime(), "NTFS timestamps must describe the replacement");
        }
      }
      assert.ok(found, "NTFS metadata is retained");
    }
  });
}

test("ZIP refreshes NTFS times without changing creation time, reserved bytes or unknown attributes", async () => {
  const previous = await original();
  const extra = Buffer.concat([
    Buffer.from(previous.localExtra!.subarray(0, 8)),
    Buffer.from([2, 0, 1, 0, 42]),
    Buffer.from(previous.localExtra!.subarray(8)),
    Buffer.from([3, 0, 2, 0, 43, 44]),
  ]);
  extra.writeUInt16LE(extra.length - 4, 2);
  extra.writeUInt32LE(0x12345678, 4);
  extra.writeBigUInt64LE(133444736001234567n, 33);
  previous.localExtra = extra;
  previous.centralExtra = extra;
  const before = Buffer.from(extra);
  const modified = new Date("2040-12-26T12:34:56.789Z");
  const accessed = new Date("2040-12-25T01:02:03.456Z");
  const updated = updateZipExtras(await replacement(modified, accessed), previous, "all", limits);
  const bytes = await writeZipArchive({ entries: [updated], comment: new Uint8Array() }, limits, signal);
  const result = (await readZipArchive(bytes, limits, signal)).entries[0]!;
  const expected = Buffer.from(before);
  expected.writeBigUInt64LE((BigInt(modified.getTime()) + 11644473600000n) * 10000n, 17);
  expected.writeBigUInt64LE((BigInt(accessed.getTime()) + 11644473600000n) * 10000n, 25);
  assert.deepEqual(result.localExtra, Uint8Array.from(expected));
  assert.deepEqual(result.centralExtra, Uint8Array.from(expected));
  assert.deepEqual(extra, before, "previous member metadata must not be mutated");
  assert.deepEqual(await writeZipArchive({ entries: [result], comment: new Uint8Array() }, limits, signal), bytes);
});

test("ZIP clears obsolete NTFS access time when the replacement has none", async () => {
  const updated = updateZipExtras(await replacement(new Date("2040-12-26T12:34:56Z")), await original(), "all", limits);
  for (const extra of [updated.localExtra!, updated.centralExtra!]) {
    assert.equal(new DataView(extra.buffer, extra.byteOffset, extra.byteLength).getBigUint64(20, true), 0n);
  }
});
