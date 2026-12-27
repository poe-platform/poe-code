import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { mkdirFusePath, readFuseDirectory } from '@poe-code/safe-fs/runtime-core';
import { PdfDocument } from '../document.js';
import { PdfRawTextIndex } from './raw-text-index.js';
import { streamLogicalTextChunks } from './logical-text-stream.js';
import { extractPageFromDisplayList, formatExtractedPageText } from './text.js';

// PyMuPDF 1.26.4, Helvetica 12; logical/raw expectations recorded with Poppler 26.12.
// Layout retains the existing column gaps, including its one-space control.
const cases = [
  ['table', 'Item Count\nApples 12\nPears 7', 'Item     Count\nApples    12\nPears     7'],
  ['table-one-space', 'Item Count\nApples 12\nPears 7', 'Item Count\nApples 12\nPears 7'],
  ['aligned', 'Label Value\nLabel Value\nLabel Value', 'Label   Value\nLabel   Value\nLabel   Value'],
  ['two-rows', 'Item Count\nApples 12', 'Item     Count\nApples    12'],
  ['spaces1', 'Item Count', 'Item Count'],
  ['spaces2', 'Item Count', 'Item Count'],
  ['spaces5', 'Item\n\nCount', 'Item   Count'],
  ['spaces10', 'Item\n\nCount', 'Item   Count'],
] as const;

for (const [name, expected, layout] of cases) for (const mode of ['logical', 'raw', 'layout'] as const) {
  for (const retained of [false, true]) it(`keeps compact table rows (${name}, ${mode}, retained=${retained})`, async () => {
    const document = PdfDocument.load(readFileSync(new URL(`../fixtures/compact-table/${name}.pdf`, import.meta.url)));
    const display = document.getPage(0).getDisplayList();
    let output = '';
    if (!retained) output = formatExtractedPageText(extractPageFromDisplayList(display, { mode }), { mode });
    else {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, '/scratch');
      const index = await PdfRawTextIndex.create(display.glyphs, { fs, directory: '/scratch' }, { mode });
      try {
        if (mode === 'layout') for await (const part of index.layoutText()) output += part;
        else for await (const part of streamLogicalTextChunks(index)) output += new TextDecoder().decode(part);
      } finally { await index.close(); }
      expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
      await fs.destroy();
    }
    expect(output).toBe(mode === 'layout' ? layout : mode === 'raw' ? expected.replace(/\n\n/g, ' ') : expected);
  });
}
