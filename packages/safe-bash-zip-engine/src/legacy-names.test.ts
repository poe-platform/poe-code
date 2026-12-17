import assert from "node:assert/strict";
import test from "node:test";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { makeZipEntry, readZipArchive, writeZipArchive } from "./zip-format.js";

const limits = settings({});
const signal = new AbortController().signal;

// Info-ZIP UnZip 6.0, LC_ALL=C.UTF-8, unzip -Z1 -O CP437:
// unflagged c3 a9 is ├⌐ for FAT, HPFS and NTFS; Unix retains UTF-8 é.
for (const host of [0, 6, 11, 3]) for (const flags of [0, 0x800]) {
  test(`ZIP filename encoding respects origin ${host} and UTF-8 flag ${flags}`, async () => {
    const entry = await makeZipEntry("xx.txt", Uint8Array.of(42), {
      modified: new Date(2024, 0, 2), mode: 0o100644, directory: false, symlink: false,
    }, limits, signal, 0);
    entry.flags = flags;
    entry.versionMadeBy = (host << 8) | 20;
    const bytes = Buffer.from(await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal));
    const localName = bytes.indexOf("xx.txt");
    const centralName = bytes.indexOf("xx.txt", localName + 6);
    bytes.set([0xc3, 0xa9], localName);
    bytes.set([0xc3, 0xa9], centralName);
    const expected = flags || host === 3 ? "é.txt" : "├⌐.txt";
    const archive = await readZipArchive(bytes, limits, signal);
    assert.equal(archive.entries[0]!.name, expected);
    const rewritten = await readZipArchive(await writeZipArchive(archive, limits, signal), limits, signal);
    assert.equal(rewritten.entries[0]!.name, expected);
    assert.deepEqual(rewritten.entries[0]!.rawName, archive.entries[0]!.rawName);
  });
}
