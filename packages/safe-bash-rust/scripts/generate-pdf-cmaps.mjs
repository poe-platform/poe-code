// Run: node --import tsx packages/safe-bash-rust/scripts/generate-pdf-cmaps.mjs
// Reuse the checked Adobe ranges and provenance from pdf-ast's generator.
import { writeFile } from 'node:fs/promises';
import { UNIKS_H } from '../../pdf-ast/src/fonts/uniks-data.ts';
import { UNIKS_UCS2_H } from '../../pdf-ast/src/fonts/uniks-ucs2-data.ts';
import { UNICNS_H } from '../../pdf-ast/src/fonts/unicns-data.ts';
import { UNIGB_H } from '../../pdf-ast/src/fonts/unigb-data.ts';

for (const [name, ranges] of Object.entries({
  'UniKS-UTF16-H': UNIKS_H,
  'UniKS-UCS2-H': UNIKS_UCS2_H,
  'UniCNS-UTF16-H': UNICNS_H,
  'UniGB-UTF16-H': UNIGB_H,
})) {
  const bytes = Buffer.alloc(ranges.length / 3 * 10);
  for (let i = 0; i < ranges.length; i += 3) {
    bytes.writeUInt32BE(ranges[i], i / 3 * 10);
    bytes.writeUInt32BE(ranges[i + 1], i / 3 * 10 + 4);
    bytes.writeUInt16BE(ranges[i + 2], i / 3 * 10 + 8);
  }
  await writeFile(new URL(`../src/commands/pdf_cmaps/${name}.cmap`, import.meta.url), bytes);
}
