import { expect, it, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { PagedStorage, PagedStorageCache } from '@poe-code/safe-fs/storage';
import { parseXmlStream } from '@poe-code/safe-fs/xml';
import { defaultSsconvertLimits, type CapabilityContext } from '@poe-code/spreadsheet-engine';
import type { Workbook } from '@poe-code/spreadsheet-ast';
import { createXlsxCellStorage } from './cell-storage.js';
import { createSharedStringStorage } from './shared-string-storage.js';
import { createXlsxWriter } from './xlsx.js';

const defaults = vi.hoisted(() => ({ entries: 2, capacities: [] as number[] }));
vi.mock('@poe-code/safe-fs/storage', async importOriginal => {
  const actual = await importOriginal<typeof import('@poe-code/safe-fs/storage')>();
  return { ...actual, IntegerTable: class extends actual.IntegerTable {
    constructor(storage: ConstructorParameters<typeof actual.IntegerTable>[0], entries = defaults.entries) {
      super(storage, entries);
      defaults.capacities.push(entries);
    }
  } };
});

it.each([2, 5])('inherits a shared table default of %i entries for cells and strings while spilling', async entries => {
  defaults.entries = entries;
  defaults.capacities = [];
  const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(1);
  const write = vi.spyOn(fs, 'write'), release = vi.spyOn(fs, 'release');
  const cleanup: (() => void | Promise<void>)[] = [];
  const context: CapabilityContext = {
    signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: 'C', timezone: 'UTC' },
    own(close) { cleanup.push(close); },
    createWorkingStorage() { return new PagedStorage({ fs, cwd: '/', env: {}, signal: this.signal }, undefined, cache); }
  };
  try {
    const cells = createXlsxCellStorage(context), sheet = cells.sheet(0);
    const strings = createSharedStringStorage(context, namespace => namespace === 'urn:strings');
    expect(defaults.capacities).toEqual([entries, entries, entries]);
    for (let index = 0; index <= entries; index++) {
      await sheet.set(index, { row: entries - index, column: 0, value: { kind: 'string', value: 'x'.repeat(20000) } });
      const node = await parseXmlStream([`<si xmlns="urn:strings"><t>Value ${index}</t></si>`]);
      await strings.accept(node);
    }
    await strings.decode();
    for (let index = entries; index >= 0; index--) {
      expect(await sheet.get(index)).toEqual({ row: entries - index, column: 0, value: { kind: 'string', value: 'x'.repeat(20000) } });
      expect((await strings.get(index))?.value).toBe(`Value ${index}`);
    }
    let row = 0;
    for await (const cell of cells.values(0, true)) expect(cell.row).toBe(row++);
    expect(row).toBe(entries + 1);
    expect(write).toHaveBeenCalled();
    expect(cache.residentBytes).toBeLessThanOrEqual(cache.pageBytes);
  } finally { for (const close of cleanup.reverse()) await close(); }
  expect(release).toHaveBeenCalled();
  expect(cache.residentBytes).toBe(0);
});

it.each([2, 5])('inherits a shared table default of %i entries for export without changing XLSX bytes', async entries => {
  defaults.entries = entries;
  defaults.capacities = [];
  const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(1);
  const write = vi.spyOn(fs, 'write'), release = vi.spyOn(fs, 'release');
  const context: CapabilityContext = {
    signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: 'C', timezone: 'UTC' }, own() {}
  };
  const book: Workbook = { sheets: [{ id: 's', name: 'Data', cells: Array.from({ length: entries + 1 }, (_, index) => ({
    row: entries - index, column: 0, value: { kind: 'string', value: String(index) + 'x'.repeat(20000) }
  })) }] };
  const writer = createXlsxWriter('2008');
  const expected = await writer(book, [], context);
  defaults.capacities = [];
  const actual = await writer(book, [], { ...context,
    createWorkingStorage() { return new PagedStorage({ fs, cwd: '/', env: {}, signal: this.signal }, undefined, cache); }
  });
  // The engine owns the axis index; XLSX creates the coordinate index last.
  expect(defaults.capacities.at(-1)).toBe(entries);
  expect(actual).toEqual(expected);
  expect(write).toHaveBeenCalled();
  expect(release).toHaveBeenCalled();
  expect(cache.residentBytes).toBe(0);
});
