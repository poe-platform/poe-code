import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, readZipArchive, readZipIndexedArchive, writeZipArchive } from "./zip-format.js";

const limits = settings({});
const signal = new AbortController().signal;

async function read(encoded: string, mode: string, retain = false) {
  const bytes = new Uint8Array(Buffer.from(encoded, "base64"));
  const source = { size: bytes.length, read: async (offset: number, length: number) => bytes.slice(offset, offset + length) };
  if (mode !== "indexed") return (await readZipArchive(mode === "buffer" ? bytes : source, limits, signal, { retain })).entries[0]!;
  const archive = await readZipIndexedArchive(source, limits, signal, async () => {
    const chunks: Uint8Array[] = [];
    return {
      async append(chunk: Uint8Array) { chunks.push(new Uint8Array(chunk)); },
      async finish() {
        const data = Buffer.concat(chunks);
        return { size: data.length, read: async (offset: number, length: number) => data.slice(offset, offset + length) };
      },
      async close() { chunks.length = 0; },
    };
  }, { retain });
  try { return await archive.entries.get(0); } finally { await archive.close(); }
}

// Independently generated ZIP_STORED archives with three NTFS FILETIME slots.
// DOS calendar fields are local time; only the first archive has an NTFS mtime.
const fixtures = [
  {
    name: "NTFS zero access slot",
    base64: "UEsDBBQAAAAAAFxkml0gMDo2BgAAAAYAAAAKACQAcmVwb3J0LnR4dAoAIAAAAAAAAQAYALDEf8ZHF9oBAAAAAAAAAAAAAAAAAAAAAGhlbGxvClBLAQIUAxQAAAAAAFxkml0gMDo2BgAAAAYAAAAKACQAAAAAAAAAAACkgQAAAAByZXBvcnQudHh0CgAgAAAAAAABABgAsMR/xkcX2gEAAAAAAAAAAAAAAAAAAAAAUEsFBgAAAAABAAEAXAAAAFIAAAAAAA==",
    modified: 1700000000123,
  },
  {
    name: "NTFS all-zero slots with DOS fallback",
    base64: "UEsDBBQAAAAAAFxkml0gMDo2BgAAAAYAAAAKACQAcmVwb3J0LnR4dAoAIAAAAAAAAQAYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGhlbGxvClBLAQIUAxQAAAAAAFxkml0gMDo2BgAAAAYAAAAKACQAAAAAAAAAAACkgQAAAAByZXBvcnQudHh0CgAgAAAAAAABABgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUEsFBgAAAAABAAEAXAAAAFIAAAAAAA==",
    modified: new Date(2026, 11, 26, 12, 34, 56).getTime(),
  },
];

for (const fixture of fixtures) for (const mode of ["buffer", "range", "indexed"]) {
  test(`${fixture.name} via ${mode}`, async () => {
    const entry = await read(fixture.base64, mode);
    assert.equal(entry.modified.getTime(), fixture.modified);
    assert.equal(entry.accessed, undefined);
    assert.equal(Buffer.from(await collectBytes(decodeZipEntry(entry, limits, signal), { signal })).toString(), "hello\n");
    const retained = await read(fixture.base64, mode, true);
    assert.deepEqual(await writeZipArchive({ entries: [retained], comment: new Uint8Array() }, limits, signal), new Uint8Array(Buffer.from(fixture.base64, "base64")));
  });
}
