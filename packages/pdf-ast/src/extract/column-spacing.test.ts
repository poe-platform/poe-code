import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { mkdirFusePath, readFuseDirectory } from '@poe-code/safe-fs/runtime-core';
import { PdfDocument } from '../document.js';
import { PdfRawTextIndex } from './raw-text-index.js';

for (const retained of [false, true]) it(`preserves separate lines within a wide column-spacing block (retained=${retained})`, async () => {
  const doc = PdfDocument.load(readFileSync(new URL('../fixtures/column-spacing/input.pdf', import.meta.url)));
  const page = doc.getPage(0);
  const options = { mode: 'logical' as const, colSpacing: 3 };
  let blocks: string[][][];
  if (retained) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/scratch');
    const index = await PdfRawTextIndex.create(page.evaluateDisplayList().glyphs, { fs, directory: '/scratch' }, options);
    blocks = [];
    try {
      for await (const block of index.blocks()) {
        const lines: string[][] = [];
        for await (const line of block.lines()) {
          const words: string[] = [];
          for await (const word of line.words()) {
            let text = '';
            for await (const part of word.text()) text += part;
            words.push(text);
          }
          lines.push(words);
        }
        blocks.push(lines);
      }
    } finally { await index.close(); }
    expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
  } else {
    blocks = page.extractPage(options).blocks.map(block => block.lines.map(line => line.words.map(word => word.text)));
  }
  // Poppler's full recorded XML and coordinates are checked by pdftotext.
  expect(blocks).toEqual([[['LEFT'], ['RIGHT']]]);
});
