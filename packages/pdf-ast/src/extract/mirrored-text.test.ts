import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { PdfDocument } from '../document.js';
import { PdfRawTextIndex } from './raw-text-index.js';
import { streamRawTextChunks } from './raw-text-stream.js';
import { streamBidiText } from './bidi-text-stream.js';
import { streamLogicalTextChunks } from './logical-text-stream.js';
import { extractPageFromDisplayList, formatExtractedPageText } from './text.js';

// PDFium testing/resources/hebrew_mirrored.pdf, a84323421e94f484faca52dd9d027934eba42ab8.
const bytes = readFileSync(new URL('../fixtures/hebrew-mirrored.pdf', import.meta.url));

it('honors an explicit word break threshold for reversed raw glyphs', () => {
  const document = PdfDocument.load(bytes), page = document.getPage(0);
  page.setRawContentStream('BT /F1 12 Tf -1 0 0 1 50 40 Tm [<01>5<05>] TJ ET');
  const display = page.evaluateDisplayList();
  const extracted = extractPageFromDisplayList(display, { mode: 'raw', wordBreakThreshold: Infinity });
  expect(extracted.blocks.flatMap(block => block.lines.flatMap(line => line.words.map(word => word.text))))
    .toEqual([display.glyphs.map(glyph => glyph.unicode).join('')]);
});
for (const matrix of ['-1 0 0 1', '1 0 0 1', '-1 0 0 -1']) {
  for (const ascii of [false, true]) for (const mode of ['logical', 'layout', 'raw', 'bbox'] as const) {
    it(`extracts mirrored text without confusing rotation (${matrix}, ascii=${ascii}, ${mode})`, async () => {
      const document = PdfDocument.load(bytes), page = document.getPage(0);
      page.setRawContentStream(`BT /F1 12 Tf ${matrix} 50 40 Tm [<01>5<05>] TJ ET`);
      const original = page.evaluateDisplayList();
      const display = ascii ? { ...original, glyphs: original.glyphs.map((g, i) => ({ ...g, unicode: i ? 'B' : 'A' })) } : original;
      const reflected = matrix === '-1 0 0 1';
      const words = reflected && mode !== 'raw' ? (ascii ? ['B', 'A'] : ['ב', 'ן']) : (ascii ? ['A', 'B'] : ['ן', 'ב']);
      const expected = ascii ? words.join(reflected && mode === 'raw' ? ' ' : '')
        : reflected && mode === 'raw' ? '\u202bן\u202c \u202bב\u202c' : `\u202b${[...words].reverse().join('')}\u202c`;
      const options = { mode };
      const extracted = extractPageFromDisplayList(display, options);
      if (mode === 'bbox') {
        expect(extracted.blocks.flatMap(b => b.lines.flatMap(l => l.words.map(w => w.text)))).toEqual(reflected ? words : [words.join('')]);
        if (reflected) {
          const boxes = extracted.blocks[0]!.lines[0]!.words;
          expect(boxes[0]!.bbox[0]).toBeCloseTo(40.028, 6);
          expect(boxes[0]!.bbox[2]).toBeCloseTo(46.532, 6);
          expect(boxes[1]!.bbox[0]).toBeCloseTo(46.472, 6);
          expect(boxes[1]!.bbox[2]).toBe(50);
        }
      } else expect(formatExtractedPageText(extracted, options).trim()).toBe(expected);
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
      const storage = { fs: fs, directory: '/scratch' };
      const index = await PdfRawTextIndex.create(display.glyphs, storage, options);
      try {
        if (mode === 'bbox') {
          const actual: string[] = [];
          for await (const block of index.blocks()) for await (const line of block.lines()) for await (const word of line.words()) {
            let text = ''; for await (const part of word.text()) text += part; actual.push(text);
          }
          expect(actual).toEqual(reflected ? words : [words.join('')]);
        } else {
          let output = ''; const decoder = new TextDecoder();
          if (mode === 'layout') for await (const part of index.layoutText()) output += part;
          else for await (const part of mode === 'raw' ? streamRawTextChunks(display.glyphs, storage) : streamBidiText(streamLogicalTextChunks(index), storage, ascii, false)) output += decoder.decode(part, { stream: true });
          output += decoder.decode();
          expect(output.trim()).toBe(expected);
        }
      } finally { await index.close(); }
      expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
    });
  }
}
