import assert from "node:assert/strict";
import test from "node:test";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { makeZipEntry, readZipArchive, writeZipArchive } from "./zip-format.js";

const limits = settings({});
const signal = new AbortController().signal;

test("ZIP reads the Unix ownership it writes, including IDs above 16 bits", async () => {
  const entry = await makeZipEntry("file", new Uint8Array([65]), { modified: new Date(2024, 0, 2), mode: 0o100644, directory: false, symlink: false, uid: 123456, gid: 234567 }, limits, signal, 0);
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  for (const source of [bytes, { size: bytes.length, read: async (offset: number, size: number) => bytes.slice(offset, offset + size) }]) {
    const actual = (await readZipArchive(source, limits, signal)).entries[0]!;
    assert.equal(actual.uid, 123456);
    assert.equal(actual.gid, 234567);
  }
});

test("ZIP Unicode controls escape UTF-8 codepoints or ignore Unicode path extras", async () => {
  const entry = await makeZipEntry("é😀.txt", new Uint8Array([65]), { modified: new Date(2024, 0, 2), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  assert.equal((await readZipArchive(bytes, limits, signal, { unicode: "escape" })).entries[0]!.name, "#U00e9#L01f600.txt");
  assert.equal((await readZipArchive(bytes, limits, signal)).entries[0]!.name, "é😀.txt");
});

test("ZIP reads legacy Unix ownership and rejects malformed new ownership", async () => {
  for (const [extra, uid, gid] of [
    [Uint8Array.from([0x55, 0x78, 4, 0, 12, 0, 34, 0]), 12, 34],
    [Uint8Array.from([0x55, 0x58, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 56, 0, 78, 0]), 56, 78],
  ] as const) {
    const entry = await makeZipEntry("file", new Uint8Array(), { modified: new Date(2024, 0, 2), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
    if (extra[1] === 0x58) entry.modified = new Date(0);
    entry.localExtra = extra; entry.centralExtra = new Uint8Array();
    const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
    const actual = (await readZipArchive(bytes, limits, signal)).entries[0]!;
    assert.equal(actual.uid, uid); assert.equal(actual.gid, gid);
  }
  const entry = await makeZipEntry("file", new Uint8Array(), { modified: new Date(2024, 0, 2), mode: 0o100644, directory: false, symlink: false, uid: 12, gid: 34 }, limits, signal, 0);
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const malformed = Uint8Array.from(bytes);
  const field = Buffer.from(bytes).indexOf(Buffer.from([0x75, 0x78, 11, 0, 1, 4]));
  assert.ok(field > 0);
  malformed[field + 5] = 5;
  await assert.rejects(readZipArchive(malformed, limits, signal), /Unix ownership/);
});
