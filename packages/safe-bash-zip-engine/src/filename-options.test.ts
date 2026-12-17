import assert from "node:assert/strict";
import test from "node:test";
import { zipDosName } from "./zip/names.js";
import { normalizeZipOption } from "./zip/options.js";

// Recorded Info-ZIP 3.0 Unix, LC_ALL=C.UTF-8: ASCII case conversion and
// 8.3 truncation count bytes, retaining non-ASCII bytes and control characters.
for (const [source, expected] of [["écho long.txt", "éCHOLON.TXT"], ["ßfile.txt", "ßFILE.TXT"], ["a\\b.txt", "A\\B.TXT"], ["a\u0001b.txt", "A\u0001B.TXT"], ["long filename.txt", "LONGFILE.TXT"]]) {
  test(`DOS filename ${JSON.stringify(source)}`, () => assert.equal(zipDosName(source!), expected));
}
for (const [option, expected] of [["--unicode=escape", "-UN=escape"], ["--show-unicode", "-su"], ["--show-just-unicode", "-sU"]]) {
  test(`ZIP option ${option}`, () => assert.equal(normalizeZipOption(option!), expected));
}

test("ZIP reports stale Unicode path checksums to the caller", async () => {
  const { makeZipEntry, writeZipArchive, readZipArchive } = await import("./zip-format.js");
  const { settings } = await import("safe-bash-io-engine/commands/archive/internal");
  const limits = settings({}), signal = new AbortController().signal;
  const entry = await makeZipEntry("plain.txt", Uint8Array.of(42), { modified: new Date("2024-01-02T00:00:00Z"), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
  entry.flags = 0;
  entry.localExtra = entry.centralExtra = Uint8Array.of(0x75, 0x70, 6, 0, 1, 0, 0, 0, 0, 65);
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const warnings: string[] = [];
  await readZipArchive(bytes, limits, signal, { onUnicodeMismatch: name => warnings.push(name) });
  assert.deepEqual(warnings, ["plain.txt"]);
  await assert.rejects(readZipArchive(bytes, limits, signal, { onUnicodeMismatch() { throw new Error("mismatched Unicode"); } }), /mismatched Unicode/);
});

test("ZIP local-name mode ignores Unicode path fields and remains writable", async () => {
  const { makeZipEntry, writeZipArchive, readZipArchive, crc32 } = await import("./zip-format.js");
  const { settings } = await import("safe-bash-io-engine/commands/archive/internal");
  const limits = settings({}), signal = new AbortController().signal;
  const entry = await makeZipEntry("é.txt", Uint8Array.of(42), { modified: new Date("2024-01-02T00:00:00Z"), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
  entry.rawName = new TextEncoder().encode("local.txt"); entry.flags = 0;
  const unicode = new TextEncoder().encode(entry.name), extra = new Uint8Array(9 + unicode.length);
  const view = new DataView(extra.buffer); view.setUint16(0, 0x7075, true); view.setUint16(2, 5 + unicode.length, true); extra[4] = 1; view.setUint32(5, crc32(entry.rawName), true); extra.set(unicode, 9);
  entry.localExtra = entry.centralExtra = extra;
  const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
  const local = await readZipArchive(bytes, limits, signal, { unicode: "local" });
  assert.equal(local.entries[0]!.name, "local.txt");
  assert.equal((await readZipArchive(await writeZipArchive(local, limits, signal), limits, signal)).entries[0]!.name, "local.txt");
});
