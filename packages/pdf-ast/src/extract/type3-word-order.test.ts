import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import type { PdfPlacedGlyph } from '../ast.js';
import { type3WordOrder, type Type3Word, type Type3OrderReply, type Type3OrderRequest } from './type3-word-order.js';

function glyph(x: number, y: number, size = 10): PdfPlacedGlyph {
  return { unicode: 'a', charCode: 97, bbox: [x, y, x + 1, y + size], baselineY: y,
    matrix: [1, 0, 0, 1, x, y], advanceWidth: 1, type3AdvanceWidth: 1,
    fontSize: size, type3FontSize: size, fontName: '', color: { r: 0, g: 0, b: 0 } };
}
function run(glyphs: PdfPlacedGlyph[], fixedPitch?: number) {
  const pool: Type3Word[] = [], output: Type3OrderRequest[] = [];
  let reads = 0, writes = 0, reply: Type3OrderReply;
  const program = type3WordOrder(glyphs.length ? 0 : -1, fixedPitch);
  for (let step = program.next(); !step.done; step = program.next(reply)) {
    const request = step.value; reply = undefined;
    if (request.kind === 'glyph') reply = { glyph: glyphs[request.position]!, next: request.position + 1 < glyphs.length ? request.position + 1 : -1 };
    else if (request.kind === 'read') { reads++; reply = [...pool[request.index]!]; }
    else if (request.kind === 'write') { writes++; pool[request.index] = [...request.word]; }
    else output.push(request);
  }
  return { reads, writes, output };
}

it('preserves source ties, overlaps, baseline buckets, subscripts and fixed spacing', () => {
  let seed = 19524;
  const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  const results = [];
  for (let trial = 0; trial < 80; trial++) {
    const glyphs = Array.from({ length: 40 }, () => glyph(random(25) * 3, random(12) * 2, 4 + random(12)));
    results.push(run(glyphs, trial % 2 ? 8 : undefined).output);
  }
  // Captured from the original full-pool scan before replacing selection.
  expect(createHash('sha256').update(JSON.stringify(results)).digest('hex')).toMatchInlineSnapshot(`"da6d4d935fba38f84dcb604abf5354b102046cc7eaae92d8e4995c4db4ea18c3"`);
  expect(run([]).output).toEqual([]);
});

for (const layout of ['rows', 'columns', 'overlap', 'long line'] as const) it(`bounds storage-operation growth for ${layout}`, () => {
  const counts = [128, 256, 512, 1024].map(count => {
    const glyphs = Array.from({ length: count }, (_, i) => layout === 'overlap' ? glyph(0, i % 2)
      : layout === 'long line' ? glyph(i * 5, 0)
      : layout === 'rows' ? glyph((i % 16) * 5, -Math.floor(i / 16) * 12)
        : glyph(Math.floor(i / (count / 4)) * 100, -(i % (count / 4)) * 12));
    const result = run(glyphs);
    expect(result.output).toHaveLength(count);
    return result.reads + result.writes;
  });
  for (let i = 1; i < counts.length; i++) expect(counts[i]!).toBeLessThan(counts[i - 1]! * 2.8);
  expect(counts.at(-1)!).toBeLessThan(256 * 1024);
});
