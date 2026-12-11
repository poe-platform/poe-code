import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, makeZipEntryFromSource, readZipArchive, writeZipArchive, type ZipEntry } from "./zip-format.js";

for (const mode of ["buffered", "staged", "live"] as const) {
  for (const content of ["text", "binary-first", "binary-last", "neutral"] as const) {
    test(`${mode} content classification preserves all bytes and CRC: ${content}`, async () => {
      const signal = new AbortController().signal;
      const limits = settings({ limits: { chunkSize: 1024 } });
      const payload = new Uint8Array(3073).fill(content === "neutral" ? 7 : 65);
      if (content === "binary-first") payload[0] = 0;
      if (content === "binary-last") payload[payload.length - 1] = 0;
      const attributes = { modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false };
      const source = async function* () { for (let offset = 0; offset < payload.length; offset += 1024) yield payload.subarray(offset, offset + 1024); };
      let entry: ZipEntry;
      if (mode === "staged") entry = await makeZipEntryFromSource("content", source(), attributes, limits, signal, async chunks => {
        const bytes = await collectBytes(chunks, { signal });
        return { size: bytes.length, async read(offset, length) { return bytes.slice(offset, offset + length); } };
      }, 6, true);
      else {
        entry = await makeZipEntry("content", mode === "live" ? new Uint8Array() : payload, attributes, limits, signal, mode === "live" ? 0 : 6, true);
        if (mode === "live") { entry.method = 8; entry.source = source(); entry.expectedSize = payload.length; }
      }
      const bytes = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal);
      const decoded = (await readZipArchive(bytes, limits, signal)).entries[0]!;
      assert.equal(decoded.internalAttributes, content === "text" ? 1 : 0);
      assert.deepEqual(await collectBytes(decodeZipEntry(decoded, limits, signal), { signal }), payload);
      decoded.crc32 ^= 1;
      await assert.rejects(collectBytes(decodeZipEntry(decoded, limits, signal), { signal }), /CRC/);
    });
  }
}
