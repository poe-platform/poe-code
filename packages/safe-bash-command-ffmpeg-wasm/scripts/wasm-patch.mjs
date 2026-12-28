import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { loadBsdiff } from 'bsdiff-wasm';
import bzip from 'seek-bzip';

export async function createWasmPatch(base, target) {
  const tool = await loadBsdiff();
  tool.FS.writeFile('/base', base);
  tool.FS.writeFile('/target', target);
  tool.callMain(['/base', '/target', '/patch']);
  const patch = Buffer.from(tool.FS.readFile('/patch'));
  assert.equal(patch.subarray(0, 8).toString(), 'BSDIFF40');
  const integer = (bytes, offset) => {
    const raw = bytes.readBigUInt64LE(offset), magnitude = Number(raw & 0x7fffffffffffffffn);
    assert.ok(Number.isSafeInteger(magnitude));
    return raw >> 63n ? -magnitude : magnitude;
  };
  const controlSize = integer(patch, 8), diffSize = integer(patch, 16);
  assert.equal(integer(patch, 24), target.length);
  const controls = Buffer.from(bzip.decode(patch.subarray(32, 32 + controlSize)));
  const differences = bzip.decode(patch.subarray(32 + controlSize, 32 + controlSize + diffSize));
  const literals = bzip.decode(patch.subarray(32 + controlSize + diffSize));
  assert.equal(controls.length % 24, 0);
  const header = Buffer.alloc(12 + controls.length / 2);
  header.writeUInt32LE(target.length, 0);
  header.writeUInt32LE(controls.length / 2, 4);
  header.writeUInt32LE(differences.length, 8);
  for (let offset = 0; offset < controls.length; offset += 8) header.writeInt32LE(integer(controls, offset), 12 + offset / 2);
  return gzipSync(Buffer.concat([header, differences, literals]), { level: 9 });
}
