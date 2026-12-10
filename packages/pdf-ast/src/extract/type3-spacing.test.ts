import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { PagedStorage } from '@poe-code/safe-fs/storage';
import { orderedTextGlyphs } from './ordered-text-glyphs.js';
import { TYPE3_WORD_BYTES } from './type3-word-order.js';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { PdfDocument } from '../document.js';
import { extractPageFromDisplayList, formatExtractedPageText } from './text.js';
import { PdfRawTextIndex } from './raw-text-index.js';
import { streamLogicalTextChunks } from './logical-text-stream.js';

const bytes = readFileSync(new URL('../fixtures/pdfjs-Type3WordSpacing.pdf', import.meta.url));
const expected = 'ab\nbaba\nabba\nabab\nabbaabba\nba\nabab baba abbaabba\nab\nba\nabba';
it('matches Poppler Type 3 word and line grouping in buffered and retained extraction', async () => {
  const display = PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
  const options = { mode: 'logical' as const };
  expect(formatExtractedPageText(extractPageFromDisplayList(display, options), options)).toBe(expected);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
  const index = await PdfRawTextIndex.create(display.glyphs, { fs: fs, directory: '/scratch' }, { ...options, pageWidth: 300 });
  try {
    let result = ''; const decoder = new TextDecoder();
    for await (const part of streamLogicalTextChunks(index)) result += decoder.decode(part);
    expect(result).toBe(expected);
  } finally { await index.close(); }
  expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
});

for (const fixedPitch of [undefined, 8]) it(`preserves variable Type 3 spacing in layout output (pitch=${fixedPitch})`, async () => {
  const display = PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
  const options = { mode: 'layout' as const, fixedPitch };
  const buffered = formatExtractedPageText(extractPageFromDisplayList(display, options), options);
  expect(buffered.split('\n').length).toBeGreaterThan(1);
  expect(new Set(buffered.split('\n').map(line => line.trim())).size).toBeGreaterThan(3);
  expect([...buffered].filter(char => char === 'a' || char === 'b')).toHaveLength(48);
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
  const index = await PdfRawTextIndex.create(display.glyphs, { fs: fs, directory: '/scratch' }, options);
  try {
    let result = '';
    for await (const part of index.layoutText(options)) result += part;
    expect(result).toBe(buffered);
  } finally { await index.close(); }
  expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
});

it('releases Type 3 storage on limits and cancellation', async () => {
  const glyphs = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs;
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
  const storage = { fs: fs, directory: '/scratch' };
  await expect(PdfRawTextIndex.create(glyphs, storage, { mode: 'logical', maxStorageBytes: 16384 })).rejects.toMatchObject({ code: 'E_LIMIT' });
  const controller = new AbortController();
  const input = (async function* () { yield* glyphs; controller.abort(); })();
  await expect(PdfRawTextIndex.create(input, storage, { mode: 'logical', signal: controller.signal })).rejects.toThrow();
  expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
});

for (const frozen of [false, true]) it(`cancels indexed Type 3 selection and closes sort storage (frozen clock=${frozen})`, async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
  const controller = new AbortController();
  const backing = new PagedStorage({ fs: fs, cwd: '/scratch', env: {}, signal: controller.signal }, 4);
  const template = PdfDocument.load(bytes).getPage(0).evaluateDisplayList().glyphs[0]!;
  const glyphs = Array.from({ length: 128 }, (_, i) => ({ ...template, unicode: 'a', baselineY: i * 12 }));
  let reads = 0, clock = 0;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => frozen ? 0 : clock += 9);
  const abort = new Error('cancel word selection');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const input = orderedTextGlyphs(glyphs, {
    allocate: length => backing.allocate(length),
    write: (position, value) => backing.write(position, value),
    async read(position, length) {
      if (length === TYPE3_WORD_BYTES && ++reads === 1) timer = setTimeout(() => controller.abort(abort), 0);
      return backing.read(position, length);
    },
  }, { fs: fs, directory: '/scratch' }, { signal: controller.signal });
  try {
    await expect(input.next()).rejects.toBe(abort);
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(frozen ? 1024 : 64);
  } finally {
    clearTimeout(timer); now.mockRestore(); await input.return(); await backing.close();
  }
  expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
});
