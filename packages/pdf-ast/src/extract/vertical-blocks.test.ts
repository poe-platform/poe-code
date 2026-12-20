import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { mkdirFusePath, readFuseDirectory } from '@poe-code/safe-fs/runtime-core';
import { PdfDocument } from '../document.js';
import { PdfRawTextIndex } from './raw-text-index.js';

for (const name of ['case', 'neighbor', 'arabic']) for (const retained of [false, true]) {
  it(`retains baseline block boundaries and one flow: ${name} (retained=${retained})`, async () => {
    const input = readFileSync(new URL(name === 'arabic' ? '../fixtures/pdfjs-ArabicCIDTrueType.pdf' : `../fixtures/vertical-blocks/${name}.pdf`, import.meta.url));
    const page = PdfDocument.load(input).getPage(0);
    const expected = name === 'neighbor' ? [[0, 4]] : [[0, 2], [0, 2]];
    if (!retained) {
      expect(page.extractPage({ mode: 'logical' }).blocks.map(block => [block.flowIndex, block.lines.length])).toEqual(expected);
      return;
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/scratch');
    const glyphs = page.evaluateDisplayList().glyphs;
    const storage = { fs, directory: '/scratch' };
    const index = await PdfRawTextIndex.create(glyphs, storage, { mode: 'logical', maxBlocks: expected.length });
    try {
      const blocks: number[][] = [];
      for await (const block of index.blocks()) {
        let lines = 0;
        for await (const line of block.lines()) { void line; lines++; }
        blocks.push([block.flowIndex!, lines]);
      }
      expect(blocks).toEqual(expected);
    } finally { await index.close(); }
    await expect(PdfRawTextIndex.create(glyphs, storage, { mode: 'logical', maxBlocks: expected.length - 1 })).rejects.toThrow('PDF text block limit exceeded');
    expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
  });
}
