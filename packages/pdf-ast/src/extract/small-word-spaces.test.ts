import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { PdfDocument } from '../document.js';
import { PdfRawTextIndex } from './raw-text-index.js';
import { extractPageFromDisplayList, type ExtractTextOptions } from './text.js';

const fixtures = [{
  name: 'iucr-small-word-spaces',
  sentence: 'minimum set of diffraction intensities. By a similar approach, the number of two-',
  content: 'BT /F5 1 Tf 9.9627 0 0 9.9627 60 700 Tm [(minimum)-210.8(set)-210.6(of)-203.9(diffrac)-11.7(tion)-203.6(inte)-10.9(nsities)43.7(.)-203.6(B)0(y)-203.5(a)-203.6(similar)-213.6(approach,)-215.2(the)-208.2(number)-213.1(of)-203.9(two-)]TJ ET',
}, {
  name: 'pdfbox-3044-ligatures',
  sentence: 'Heavy ion collisions at the Large Hadron Collider (LHC) provide an opportunity for an unprecedented expansion',
  content: `q BT /R16 9.96264 Tf 1 0 0 1 70.92 685.9 Tm
(Hea)Tj 15.8198 0 Td (vy)Tj 12.5823 0 Td (ion)Tj 15.3419 0 Td
(collisions)Tj 40.7566 0 Td (at)Tj 9.83301 0 Td (the)Tj 14.8641 0 Td
(Lar)Tj 13.7878 0 Td (ge)Tj 11.8645 0 Td (Hadron)Tj 32.4772 0 Td
(Collider)Tj 35.2473 0 Td (\\(LHC\\))Tj 29.2602 0 Td (pro)Tj 13.2997 0 Td
(vide)Tj 19.5353 0 Td (an)Tj 12.1045 0 Td (opportunity)Tj 49.0143 0 Td
(for)Tj 14.266 0 Td (an)Tj 11.9845 0 Td (unprecedented)Tj 60.7507 0 Td
(e)Tj 4.31338 0 Td (xpansion)Tj ET Q`,
}];

for (const { name, sentence, content } of fixtures) for (const mode of ['logical', 'layout', 'raw'] as const) for (const isolated of [false, true]) {
  it(`extracts small positioned word gaps without splitting kerning (${name}, ${mode}, isolated=${isolated})`, async () => {
    const bytes = readFileSync(new URL(`../fixtures/${name}.pdf`, import.meta.url));
    const document = PdfDocument.load(bytes), page = document.getPage(0);
    if (isolated) page.setRawContentStream(content);
    const display = page.evaluateDisplayList(), options: ExtractTextOptions = { mode };
    const extracted = extractPageFromDisplayList(display, options);
    const lines = extracted.blocks.flatMap(block => block.lines.map(line => line.words.map(word => word.text).join(' ')));
    const sentences = [sentence];
    if (!isolated && name === 'pdfbox-3044-ligatures') sentences.push('The key component in exploiting the CMS capabilities in heavy ion collisions is the trigger system, which is crucial');
    for (const expected of sentences) expect(lines).toContain(expected);
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
    const index = await PdfRawTextIndex.create(display.glyphs, { fs: fs, directory: '/scratch' }, { ...options, pageWidth: display.width });
    const retainedLines: string[] = [];
    try {
      for await (const block of index.blocks()) for await (const line of block.lines()) {
        const words: string[] = [];
        for await (const word of line.words()) { let text = ''; for await (const part of word.text()) text += part; words.push(text); }
        retainedLines.push(words.join(' '));
      }
      for (const expected of sentences) expect(retainedLines).toContain(expected);
    } finally { await index.close(); }
    expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
  });
}
