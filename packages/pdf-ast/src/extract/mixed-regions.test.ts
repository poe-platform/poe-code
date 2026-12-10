import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { PdfDocument } from '../document.js';
import { PdfRawTextIndex } from './raw-text-index.js';
import { extractPageFromDisplayList, formatExtractedPageText } from './text.js';
import { streamLogicalTextChunks } from './logical-text-stream.js';

for (const retained of [false, true]) {
  async function extract(name: string, page: number) {
    const document = PdfDocument.load(readFileSync(new URL(`../fixtures/${name}.pdf`, import.meta.url)));
    const display = document.getPage(page).evaluateDisplayList();
    if (!retained) return formatExtractedPageText(extractPageFromDisplayList(display, { mode: 'logical' }));
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
    const index = await PdfRawTextIndex.create(display.glyphs, { fs: fs, directory: '/scratch' }, { mode: 'logical', pageWidth: display.width });
    let text = '';
    try { for await (const chunk of streamLogicalTextChunks(index)) text += new TextDecoder().decode(chunk); }
    finally { await index.close(); }
    expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
    return text;
  }

  it(`keeps a centered right table header before its body (retained=${retained})`, async () => {
    expect(await extract('verapdf-centered-table', 0)).toBe([
      'THead-TR-TH', 'TBody-TR-TD', 'TBody-TR-TD', 'TFoot-TR-TD',
      'Table 1: Example of Table structure types', '',
      'THead-TR-TH', '', 'TBody-TR-TD', 'TBody-TR-TD', 'TFoot-TR-TD',
    ].join('\n'));
  });

  it(`keeps the web banner above articles and pagination above footer columns (retained=${retained})`, async () => {
    const text = await extract('opf-web-capture', 1);
    const banner = ['Join the Preservation Army', 'The OPF is fully supporting this November\'s "Just Solve the Problem",', 'get involved now!'].join('\n');
    expect(text).toContain(banner);
    expect(text.indexOf(banner)).toBeLessThan(text.indexOf('Identifying ebooks'));
    const lines = text.split('\n').filter(Boolean);
    const pagination = lines.indexOf('1');
    expect(lines.slice(pagination, pagination + 9)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(lines.indexOf('Bloggers')).toBeGreaterThan(pagination + 8);
  });

  it(`reads the complete left column before offset right paragraphs (retained=${retained})`, async () => {
    const text = await extract('ibooks-offset-columns', 2);
    expect(text).toContain('Lorem ipsum');
    expect(text).toContain('Integer id porttitor');
    expect(text).toContain('eget placerat lorem ullamcorper vel.');
    expect(text.indexOf('eget placerat lorem ullamcorper vel.')).toBeLessThan(text.indexOf('Integer id porttitor'));
    expect(text.indexOf('Integer id porttitor')).toBeLessThan(text.indexOf('Cras'));
  });

  it(`keeps the summation limits before the fraction (retained=${retained})`, async () => {
    const text = await extract('word-summation', 0);
    expect(text.split('\n').filter(Boolean).slice(1)).toEqual(['∞', '6∑', '𝑛=1', '1', '𝑛2', '= 𝜋2']);
  });

  for (const [page, rows] of [
    [3, [['No Cuts', '1413', '3752', '3792', '15174', '0.058'], ['LL-Enhanced', '43', '9', '8', '107', '0.257']]],
    [7, [['Default Parameters', '0.8250'], ['Default Parameters with Early Stopping Rounds', '0.8276'], ['Grid Search Parameters with Early Stopping', '0.8272', 'Rounds']]],
    [10, [['Run 1', '0.257', '0.506'], ['Run 2', '0.260', '0.545'], ['Average', '0.258', '0.513']]],
  ] as const) it(`preserves report table rows on page ${page + 1} (retained=${retained})`, async () => {
    const text = (await extract('capstone-report', page)).split('\n').filter(Boolean).join('\n');
    for (const row of rows) expect(text).toContain(row.join('\n'));
  });
}
