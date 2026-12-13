import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { PagedStorage, PagedStorageCache } from '@poe-code/safe-fs/storage';
import { createRecordSnapshot } from '@poe-code/spreadsheet-ast/model';
import { defaultSsconvertLimits, type CapabilityContext } from '@poe-code/spreadsheet-engine';
import { createXlsxCellStorage } from './cell-storage.js';

it('replays a shared style as one immutable snapshot while charging every cell admission', async () => {
  const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(1);
  const controller = new AbortController(), cleanups: (() => void | Promise<void>)[] = [];
  const context: CapabilityContext = {
    signal: controller.signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: 'C', timezone: 'UTC' }, own(close) { cleanups.push(close); },
    createWorkingStorage() { return new PagedStorage({ fs, cwd: '/', env: {}, signal: this.signal }, undefined, cache); }
  };
  try {
    const cells = createXlsxCellStorage(context), sheet = cells.sheet(0);
    const style = { font: { name: 'é😀', bold: true } };
    await sheet.set(0, { row: 0, column: 0, value: { kind: 'number', value: 1 }, style });
    await sheet.set(1, { row: 1, column: 0, value: { kind: 'number', value: -0 }, style });
    style.font.name = 'changed';
    const first = (await sheet.get(0))!, second = (await sheet.get(1))!;
    expect(first.style).toEqual({ font: { name: 'é😀', bold: true } });
    expect(second.style).toBe(first.style);
    expect(Object.isFrozen(first.style)).toBe(true);
    expect(Object.isFrozen(first.style!.font)).toBe(true);
    expect(Object.is(second.value.kind === 'number' && second.value.value, -0)).toBe(true);
    const copy = createRecordSnapshot(context.limits);
    expect(copy(first).style).toBe(first.style);
    // Reuse must not bypass the budget for repeated logical occurrences.
    for (const budget of [{ workbookNodes: 7 }, { workbookTextBytes: 18 }]) {
      const admitted = createRecordSnapshot({ ...context.limits, ...budget });
      expect(admitted(first.style)).toBe(first.style);
      expect(() => admitted(second.style)).toThrow('limit exceeded');
    }
    expect(() => createRecordSnapshot({ ...context.limits, workbookDepth: 1 })(first.style)).toThrow('depth');
    const other = cells.sheet(1);
    await other.set(0, { row: 0, column: 0, value: { kind: 'number', value: 2 }, style });
    expect((await other.get(0))!.style).toEqual(style);
    const replayed = (await sheet.get(0))!.style;
    expect(replayed).toEqual(first.style);
    expect(replayed).not.toBe(first.style);
    controller.abort(new Error('stop replay'));
    await expect(sheet.get(0)).rejects.toThrow();
  } finally {
    for (const close of cleanups.reverse()) await close();
    expect(cache.residentBytes).toBe(0);
    await fs.destroy?.();
  }
});

it('does not retain an oversized decoded style between reads', async () => {
  const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(1);
  const cleanups: (() => void | Promise<void>)[] = [];
  const context: CapabilityContext = {
    signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: 'C', timezone: 'UTC' }, own(close) { cleanups.push(close); },
    createWorkingStorage() { return new PagedStorage({ fs, cwd: '/', env: {}, signal: this.signal }, undefined, cache); }
  };
  try {
    const sheet = createXlsxCellStorage(context).sheet(0), style = { text: '😀'.repeat(5000) };
    await sheet.set(0, { row: 0, column: 0, value: { kind: 'blank' }, style });
    const first = (await sheet.get(0))!, second = (await sheet.get(0))!;
    expect(second.style).toEqual(style);
    expect(second.style).not.toBe(first.style);
  } finally { for (const close of cleanups.reverse()) await close(); await fs.destroy?.(); }
});
