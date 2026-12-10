import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { cosArray, cosNumber, dictSet } from '../ast.js';
import { PdfDocument } from '../document.js';
import { PdfRawTextIndex } from './raw-text-index.js';
import { extractPageFromDisplayList, formatExtractedPageText } from './text.js';

const original = readFileSync(new URL('../fixtures/pdfjs-issue6605.pdf', import.meta.url));

it.each([1, 2])('uses physical Type3 size when nominal size is multiplied by %s', async factor => {
  const doc = PdfDocument.load(original), page = doc.getPage(0);
  const font = doc.cos.getObject(8);
  if (font?.kind !== 'dict') throw new Error('Expected Type3 font dictionary');
  dictSet(font, 'FontMatrix', cosArray([.0042 / factor, 0, 0, .0042 / factor, 0, 0].map(value => cosNumber(value))));
  page.setRawContentStream(`BT /F0 ${58 * factor} Tf 1 0 0 1 100 600 Tm <C1> Tj 1 0 0 1 100 400 Tm <C1> Tj ET`);
  const display = page.evaluateDisplayList();
  for (const mode of ['layout', 'logical', 'raw'] as const) {
    const extracted = extractPageFromDisplayList(display, { mode });
    const words = extracted.blocks.flatMap(b => b.lines.flatMap(l => l.words));
    expect(words.map(w => Math.round(w.fontSize! * 1.5))).toEqual([20, 20]);
    if (mode === 'layout') expect(formatExtractedPageText(extracted, { mode })).toBe('A\n\n\n\n\nA');
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
    const index = await PdfRawTextIndex.create(display.glyphs, { fs: fs, directory: '/scratch' }, { mode, retainFontNames: true });
    try {
      const sizes: number[] = [];
      for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) {
        sizes.push(Math.round(word.fontSize * 1.5));
        for await (const run of word.runs!()) expect(Math.round(run.fontSize * 1.5)).toBe(20);
      }
      expect(sizes).toEqual([20, 20]);
      if (mode === 'layout') {
        let text = ''; for await (const part of index.layoutText({})) text += part;
        expect(text).toBe('A\n\n\n\n\nA');
      }
    } finally { await index.close(); }
    expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
  }
});
