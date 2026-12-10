import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { PdfRawTextIndex } from './raw-text-index.js';
import { sameTextLine } from './text-glyphs.js';
import { PdfTextRecordOrder } from './text-record-order.js';
import type { PdfTextGlyph } from './stored-text-glyphs.js';

const glyph: PdfTextGlyph = { unicode: 'A', charCode: 65, fontName: 'Type3', fontSize: -10,
  bbox: [90, 90, 100, 100], baselineY: 100, advanceWidth: 10,
  matrix: [-10, 0, 0, -10, 100, 100], color: { r: 0, g: 0, b: 0 } };

it('uses the magnitude of negative font sizes for line tolerance', () => {
  expect(sameTextLine(glyph, glyph)).toBe(true);
  expect(sameTextLine(glyph, { ...glyph, matrix: [-10, 0, 0, -10, 90, 102] })).toBe(true);
});

it('consumes the first glyph even when it fails its own line predicate', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
  const degenerate: PdfTextGlyph = { ...glyph, matrix: [0, 0, 0, 0, 100, 100] };
  expect(sameTextLine(degenerate, degenerate)).toBe(false);
  // Bound the old empty-group loop synchronously, without relying on a starved timer.
  const create = PdfTextRecordOrder.create;
  let groups = 0;
  const spy = vi.spyOn(PdfTextRecordOrder, 'create').mockImplementation((...args) => {
    if (++groups > 16) throw new Error('Text grouping made no progress');
    return create.call(PdfTextRecordOrder, ...args);
  });
  try {
    const index = await PdfRawTextIndex.create([degenerate], { fs: fs, directory: '/scratch' }, { mode: 'layout' });
    try {
      let text = ''; for await (const part of index.layoutText()) text += part;
      expect(text).toBe('A');
    } finally { await index.close(); }
  } finally { spy.mockRestore(); }
  expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
});

it('observes timer cancellation while grouping and releases scratch storage', async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, '/scratch');
  const controller = new AbortController(), reason = new Error('cancel extraction');
  const glyphs = Array.from({ length: 256 }, (_, i): PdfTextGlyph => ({ ...glyph,
    matrix: [-10, 0, 0, -10, 100, i * 20], baselineY: i * 20, bbox: [90, i * 20 - 10, 100, i * 20] }));
  // Start cancellation after the global order is built, specifically during line grouping.
  const create = PdfTextRecordOrder.create;
  let orders = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const spy = vi.spyOn(PdfTextRecordOrder, 'create').mockImplementation((...args) => {
    if (++orders === 2) timer = setTimeout(() => controller.abort(reason), 0);
    return create.call(PdfTextRecordOrder, ...args);
  });
  try {
    await expect(PdfRawTextIndex.create(glyphs, { fs: fs, directory: '/scratch' }, { mode: 'layout', signal: controller.signal })).rejects.toBe(reason);
    expect(orders).toBeLessThan(256);
  } finally { clearTimeout(timer); spy.mockRestore(); }
  expect(await readFuseDirectory(fs, '/scratch')).toEqual([]);
});
