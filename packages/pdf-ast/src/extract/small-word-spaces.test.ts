import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFileSystem } from '@poe-code/safe-fs';
import { PdfDocument } from '../document.js';
import { PdfRawTextIndex } from './raw-text-index.js';
import { extractPageFromDisplayList, type ExtractTextOptions } from './text.js';

const bytes = readFileSync(new URL('../fixtures/iucr-small-word-spaces.pdf', import.meta.url));
const sentence = 'minimum set of diffraction intensities. By a similar approach, the number of two-';
const content = 'BT /F5 1 Tf 9.9627 0 0 9.9627 60 700 Tm [(minimum)-210.8(set)-210.6(of)-203.9(diffrac)-11.7(tion)-203.6(inte)-10.9(nsities)43.7(.)-203.6(B)0(y)-203.5(a)-203.6(similar)-213.6(approach,)-215.2(the)-208.2(number)-213.1(of)-203.9(two-)]TJ ET';

for (const mode of ['logical', 'layout', 'raw'] as const) for (const isolated of [false, true]) {
  it(`extracts small TJ word gaps without splitting kerning (${mode}, isolated=${isolated})`, async () => {
    const document = PdfDocument.load(bytes), page = document.getPage(0);
    if (isolated) page.setRawContentStream(content);
    const display = page.evaluateDisplayList(), options: ExtractTextOptions = { mode };
    const extracted = extractPageFromDisplayList(display, options);
    const lines = extracted.blocks.flatMap(block => block.lines.map(line => line.words.map(word => word.text).join(' ')));
    expect(lines).toContain(sentence);
    const fs = createMemoryFileSystem(); await fs.mkdir('/scratch');
    const index = await PdfRawTextIndex.create(display.glyphs, { fs, directory: '/scratch' }, { ...options, pageWidth: display.width });
    const retainedLines: string[] = [];
    try {
      for await (const block of index.blocks()) for await (const line of block.lines()) {
        const words: string[] = [];
        for await (const word of line.words()) { let text = ''; for await (const part of word.text()) text += part; words.push(text); }
        retainedLines.push(words.join(' '));
      }
      expect(retainedLines).toContain(sentence);
    } finally { await index.close(); }
    expect(await fs.readdir('/scratch')).toEqual([]);
  });
}
