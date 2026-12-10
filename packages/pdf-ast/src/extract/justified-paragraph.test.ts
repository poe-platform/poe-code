import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import type { PdfDisplayList, PdfPlacedGlyph } from '../ast.js';
import { PdfDocument } from '../document.js';
import { PdfRawTextIndex } from './raw-text-index.js';
import { extractPageFromDisplayList, formatExtractedPageText } from './text.js';
import { streamLogicalTextChunks } from './logical-text-stream.js';

const paragraph = [
  'He heard quiet steps behind him.', "That didn't bode well. Who could",
  'be following him this late at', 'night and in this deadbeat part of',
  'town? And at this particular', 'moment, just after he pulled off',
  'the big time and was making off', 'with the greenbacks.',
].join('\n');

function glyph(unicode: string, x: number, y: number, width: number): PdfPlacedGlyph {
  return { unicode, charCode: 65, bbox: [x, y, x + width, y + 10], baselineY: y,
    advanceWidth: width, matrix: [1, 0, 0, 1, x, y], fontSize: 10, fontName: 'Helvetica', color: { r: 0, g: 0, b: 0 } };
}

for (const retained of [false, true]) {
  async function extract(display: PdfDisplayList, colSpacing?: number) {
    const options = { mode: 'logical' as const, colSpacing };
    if (!retained) return formatExtractedPageText(extractPageFromDisplayList(display, options));
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
    const index = await PdfRawTextIndex.create(display.glyphs, { fs: fs, directory: '/scratch' }, { ...options, pageWidth: display.width });
    let output = '';
    try { for await (const chunk of streamLogicalTextChunks(index)) output += new TextDecoder().decode(chunk); }
    finally { await index.close(); }
    expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
    return output;
  }

  it(`keeps both LibreOffice justified paragraphs intact (retained=${retained})`, async () => {
    const doc = PdfDocument.load(readFileSync(new URL('../fixtures/libreoffice-justified-paragraph.pdf', import.meta.url)));
    for (let page = 0; page < 2; page++) {
      const display = doc.getPage(page).evaluateDisplayList();
      const expected = (page === 0 ? 'ABC 123 XYZ\n' : '') + paragraph;
      expect(await extract(display)).toBe(expected);
      expect(await extract(display, 1.5)).toBe(expected);
      expect(await extract(display, 0.7)).toContain('town?\n\nAnd\n\nat\n\nthis\n\nparticular');
    }
  });

  for (const splitRow of [0, 1, 2]) it(`joins justified words on paragraph row ${splitRow} (retained=${retained})`, async () => {
    const glyphs: PdfPlacedGlyph[] = [];
    for (let row = 0; row < 3; row++) {
      const y = 100 - row * 12;
      glyphs.push(...(row === splitRow
        ? [glyph('town?', 20, y, 25), glyph('And', 53, y, 15), glyph('at', 76, y, 10), glyph('this', 94, y, 20), glyph('particular', 122, y, 40)]
        : [glyph(`Continuous prose ${row}`, 20, y, 142)]));
    }
    const display: PdfDisplayList = { pageIndex: 0, width: 200, height: 200, rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [] };
    expect(await extract(display)).toBe([0, 1, 2].map(row => row === splitRow ? 'town? And at this particular' : `Continuous prose ${row}`).join('\n'));
  });

  it(`preserves a narrow recurring column gutter below a spanning heading (retained=${retained})`, async () => {
    const glyphs = [glyph('Spanning heading', 20, 112, 142)];
    for (let row = 0; row < 3; row++) glyphs.push(glyph(`Left ${row}`, 20, 100 - row * 12, 65), glyph(`Right ${row}`, 93, 100 - row * 12, 69));
    const display: PdfDisplayList = { pageIndex: 0, width: 200, height: 200, rotation: 0, glyphs, paths: [], images: [], operations: [], annotations: [] };
    expect((await extract(display)).split('\n').filter(Boolean)).toEqual(['Spanning heading', 'Left 0', 'Left 1', 'Left 2', 'Right 0', 'Right 1', 'Right 2']);
  });
}
