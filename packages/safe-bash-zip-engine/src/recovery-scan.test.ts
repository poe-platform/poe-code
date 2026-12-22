import assert from "node:assert/strict";
import test from "node:test";
import { collectBytes } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { decodeZipEntry, makeZipEntry, writeZipArchive } from "./zip-format.js";
import { ZipRanges } from "./zip/ranges.js";
import { repairZip } from "./zip/repair.js";
import { readZipSfx } from "./zip/sfx.js";

const limits = settings({});
const signal = new AbortController().signal;

for (const wide of [false, true]) for (const signed of [false, true]) {
  test(`ZIP recovery scans overlapping ${wide ? "ZIP64" : "classic"} ${signed ? "signed" : "unsigned"} descriptors`, async t => {
    const payload = new Uint8Array(4099).fill(0xff);
    const entry = await makeZipEntry("member", payload, { modified: new Date(2026, 0, 1), mode: 0o100644, directory: false, symlink: false }, limits, signal, 0);
    const original = await writeZipArchive({ entries: [entry], comment: new Uint8Array() }, limits, signal, true, wide);
    const header = new DataView(original.buffer, original.byteOffset, original.byteLength);
    const start = 30 + header.getUint16(26, true) + header.getUint16(28, true);
    const descriptor = start + payload.length;
    // Leave the descriptor's first four bytes inside both metadata windows.
    const prefix = 8195 - descriptor;
    const bytes = new Uint8Array(prefix + descriptor + (wide ? 20 : 12) + (signed ? 4 : 0));
    bytes.set(original.subarray(0, descriptor), prefix);
    bytes.set(original.subarray(descriptor + (signed ? 0 : 4), descriptor + (wide ? 24 : 16)), prefix + descriptor);
    if (!wide) {
      const local = new DataView(bytes.buffer);
      local.setUint32(prefix + 18, 0, true);
      local.setUint32(prefix + 22, 0, true);
    }
    const view = t.mock.method(ZipRanges.prototype, "view");
    const recovered = await repairZip(bytes, "FF", limits, signal);
    assert.equal(recovered.partial, false);
    assert.equal(recovered.archive.entries.length, 1);
    assert.equal(recovered.archive.entries[0]!.name, "member");
    assert.deepEqual(await collectBytes(decodeZipEntry(recovered.archive.entries[0]!, limits, signal), { signal }), payload);
    if (!wide) assert.ok(view.mock.callCount() < 200, `allocated ${view.mock.callCount()} numeric views`);
  });
}

test("ZIP SFX prefix scan allocates numeric views per window", async t => {
  const view = t.mock.method(ZipRanges.prototype, "view");
  await assert.rejects(readZipSfx(new Uint8Array(16384), limits, signal), /does not contain a validated archive/);
  assert.ok(view.mock.callCount() < 100, `allocated ${view.mock.callCount()} numeric views`);
});
