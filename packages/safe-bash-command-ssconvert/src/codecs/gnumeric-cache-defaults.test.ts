import { afterAll, expect, it, vi } from 'vitest';

// Keep this file's module mocks independent of the shared import cache.
vi.hoisted(() => vi.resetModules());
afterAll(() => vi.resetModules());
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { PagedStorage, PagedStorageCache } from '@poe-code/safe-fs/storage';
import { defaultSsconvertLimits, type CapabilityContext } from '@poe-code/spreadsheet-engine';
import { createGnumericNameGraph } from './gnumeric-name-graph.js';
import { createGnumericValueStorage } from './gnumeric-value-storage.js';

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

it.each([2, 5])('inherits a shared table default of %i entries and replays spilled values', async entries => {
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
    const graph = createGnumericNameGraph(context), values = createGnumericValueStorage(context), axis = values.axis();
    expect(defaults.capacities.slice(0, 4)).toEqual([entries, entries, entries, entries]);
    for (let index = 0; index <= entries; index++) {
      await graph.reject(index);
      await values.append(0, { row: index, column: 0, value: { kind: 'string', value: 'x'.repeat(20000) } });
      await axis.set({ index, sizePoints: index + 10 }, false);
      await values.formulas.set(index, `=${index}`);
    }
    for (let index = 0; index <= entries; index++) {
      expect(await graph.rejected(index)).toBe(true);
      expect(await axis.get(index)).toEqual({ metadata: { index, sizePoints: index + 10 }, implicit: false });
      expect(await values.formulas.get(index)).toBe(`=${index}`);
    }
    let count = 0;
    for await (const cell of values.cells(0)) {
      expect(cell).toEqual({ row: count++, column: 0, value: { kind: 'string', value: 'x'.repeat(20000) } });
    }
    expect(count).toBe(entries + 1);
    expect(write).toHaveBeenCalled();
    expect(cache.residentBytes).toBeLessThanOrEqual(cache.pageBytes);
  } finally { for (const close of cleanup.reverse()) await close(); }
  expect(release).toHaveBeenCalled();
  expect(cache.residentBytes).toBe(0);
});
