import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, readZipArchive, updateZipExtras, writeZipArchive } from "./zip-format.js";

for (const [instant, zone, expected] of [
  ["2023-11-14T22:13:21.900Z", "Asia/Kathmandu", [2023, 11, 15, 3, 58, 22]],
  ["2023-11-14T18:14:59Z", "Asia/Kathmandu", [2023, 11, 15, 0, 0, 0]],
  ["2023-03-12T08:00:00Z", "America/Chicago", [2023, 3, 12, 3, 0, 0]],
  ["2023-11-05T06:30:00Z", "America/Chicago", [2023, 11, 5, 1, 30, 0]],
  ["2023-11-05T07:30:00Z", "America/Chicago", [2023, 11, 5, 1, 30, 0]],
] as const) for (const strip of [false, true]) {
  test(`ZIP calendar ${instant} in ${zone}, strip extras: ${strip}`, async () => {
    const limits = settings({}), signal = new AbortController().signal;
    const modified = new Date(instant), payload = new TextEncoder().encode("new");
    let entry = await makeZipEntry("file", payload, { modified, mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
    entry.timeZone = zone;
    if (strip) entry = updateZipExtras(entry, undefined, "strip", limits);
    const bytes = Buffer.from(await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal));
    const central = bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    for (const offset of [10, central + 12]) {
      const time = bytes.readUInt16LE(offset), date = bytes.readUInt16LE(offset + 2);
      assert.deepEqual([1980 + (date >>> 9), (date >>> 5) & 15, date & 31, time >>> 11, (time >>> 5) & 63, (time & 31) * 2], expected);
    }
    const read = await readZipArchive(bytes, limits, signal);
    assert.deepEqual(await collectBytes(decodeZipEntry(read.entries[0]!, limits, signal), { signal }), payload);
    assert.deepEqual(Buffer.from(await writeZipArchive(read, limits, signal)), bytes);
    assert.equal(entry.modified.getTime(), modified.getTime());
    if (!strip) assert.equal(read.entries[0]!.modified.getTime(), Math.floor(modified.getTime() / 1000) * 1000);
  });
}
