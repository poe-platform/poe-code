import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from '@poe-code/spreadsheet-engine';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs/core';
import { createQuotaFuseFileSystem } from '@poe-code/safe-fs/fs/quota';
import { expandAxes } from '@poe-code/spreadsheet-ast';
import { createXlsxStreamWriter, readXlsx } from './xlsx.js';

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: 'C', timezone: 'UTC' } };

for (const name of ['date-column-span.xlsx', 'date-column-span-uncached.xlsx', 'date-column-span-bounded.xlsx']) {
  it(`round trips ${name} without expanding column scratch storage`, async () => {
    const input = readFileSync(new URL('./fixtures/' + name, import.meta.url));
    const expected = await readXlsx(input, context);
    const memory = createMemoryFuseFileSystem();
    const quota = createQuotaFuseFileSystem(memory, { maxOpenFiles: 32, maxFileBytes: 100 * 1024 * 1024 });
    const metrics = { reads: 0, readBytes: 0, writes: 0, writeBytes: 0, highWater: 0 };
    const fs = { ...quota,
      async read(...args: Parameters<NonNullable<typeof quota.read>>) {
        metrics.reads++; metrics.readBytes += args[3]; return quota.read!(...args);
      },
      async write(...args: Parameters<NonNullable<typeof quota.write>>) {
        metrics.writes++; metrics.writeBytes += args[3].length;
        metrics.highWater = Math.max(metrics.highWater, Number(args[2]) + args[3].length);
        return quota.write!(...args);
      }
    };
    const engine = createEngine({ workingFiles: { fs, directory: '/', cacheBytes: 16384 }, codecs: [{
      id: 'xlsx', description: '', extensions: [], async readSource(source, ctx) {
        const imported = await readXlsx(source, ctx, true);
        const writer = createXlsxStreamWriter('2008'), chunks = [];
        for await (const chunk of 'metadata' in imported ? writer(imported, [], ctx) : writer(imported, [], ctx)) chunks.push(chunk.slice());
        const actual = await readXlsx(Buffer.concat(chunks), context);
        for (let index = 0; index < expected.sheets.length; index++) {
          const before = expected.sheets[index]!, after = actual.sheets[index]!;
          expect(after.cells.map(({ row, column, formula }) => ({ row, column, formula })))
            .toEqual(before.cells.map(({ row, column, formula }) => ({ row, column, formula })));
          expect(after.cells.filter(cell => !cell.formula).map(cell => cell.value))
            .toEqual(before.cells.filter(cell => !cell.formula).map(cell => cell.value));
          expect(after.cells.filter(cell => cell.formula).map(cell => cell.value))
            .toEqual([367, 36161, 36526, 657439].map(value => ({ kind: 'number', value })));
          expect([...expandAxes(after.columns ?? [])]).toEqual([...expandAxes(before.columns ?? [])]);
        }
        return { sheets: [] };
      }
    }] });
    try {
      await engine.readWorkbook({ kind: 'range', source: { size: input.length,
        async read(at, count) { return input.subarray(at, at + count); } } }, { importType: 'xlsx' }, { signal: context.signal });
    } finally { await engine.dispose(); }
    expect(await readFuseDirectory(fs, '/')).toEqual([]);
    expect(metrics.reads, JSON.stringify(metrics)).toBeLessThan(128);
    expect(metrics.writes, JSON.stringify(metrics)).toBeLessThan(96);
    expect(metrics.readBytes, JSON.stringify(metrics)).toBeLessThan(2 * 1024 * 1024);
    expect(metrics.writeBytes, JSON.stringify(metrics)).toBeLessThan(1536 * 1024);
    expect(metrics.highWater, JSON.stringify(metrics)).toBeLessThan(256 * 1024);
  });
}

it('keeps full-width and bounded column work equal with SQLite replay storage', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(':memory:');
  database.exec('CREATE TABLE writes (sequence INTEGER PRIMARY KEY, storage INTEGER, position INTEGER, data BLOB)');
  const insert = database.prepare('INSERT INTO writes (storage, position, data) VALUES (?, ?, ?)');
  const select = database.prepare('SELECT position, data FROM writes WHERE storage = ? AND position < ? AND position + length(data) > ? ORDER BY sequence');
  const remove = database.prepare('DELETE FROM writes WHERE storage = ?');
  const measurements = [];
  let sequence = 0;
  try {
    for (const name of ['date-column-span-uncached.xlsx', 'date-column-span-bounded.xlsx']) {
      const metrics = { reads: 0, readBytes: 0, writes: 0, writeBytes: 0, highWater: 0 };
      const cleanups: (() => void | Promise<void>)[] = [];
      const ctx: CapabilityContext = { ...context, own(cleanup) { cleanups.push(cleanup); }, createWorkingStorage() {
        const storage = sequence++;
        let end = 8;
        return {
          allocate(length) {
            const position = end; end += length;
            expect(end).toBeLessThan(100 * 1024 * 1024);
            return position;
          },
          async read(position, count) {
            metrics.reads++; metrics.readBytes += count;
            const bytes = new Uint8Array(Math.min(count, end - position));
            for (const row of select.all(storage, position + bytes.length, position)) {
              const start = row.position as number, data = row.data as Uint8Array;
              const from = Math.max(position, start), to = Math.min(position + bytes.length, start + data.length);
              bytes.set(data.subarray(from - start, to - start), from - position);
            }
            return bytes;
          },
          async write(position, bytes) {
            metrics.writes++; metrics.writeBytes += bytes.length;
            metrics.highWater = Math.max(metrics.highWater, position + bytes.length);
            insert.run(storage, position, bytes);
          },
          async close() { remove.run(storage); }
        };
      } };
      try {
        const input = readFileSync(new URL('./fixtures/' + name, import.meta.url));
        const source = await readXlsx(input, ctx, true), writer = createXlsxStreamWriter('2008'), chunks = [];
        for await (const chunk of 'metadata' in source ? writer(source, [], ctx) : writer(source, [], ctx)) chunks.push(chunk.slice());
        const result = await readXlsx(Buffer.concat(chunks), context);
        expect(result.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
          .toEqual([367, 36161, 36526, 657439].map(value => ({ kind: 'number', value })));
        const columns = [...expandAxes(result.sheets[0]!.columns ?? [])];
        expect(columns.at(-1)?.index).toBe(name.includes('bounded') ? 8 : 16383);
        expect(columns.at(-1)?.style?.xlsxWidth).toBe(11);
        expect(metrics.highWater).toBeLessThan(256 * 1024);
        measurements.push(metrics);
      } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
      expect(database.prepare('SELECT count(*) AS count FROM writes').get()?.count).toBe(0);
    }
    expect(measurements[0]!.writes).toBeGreaterThan(0);
    expect(measurements[0]!.reads).toBe(measurements[1]!.reads);
    expect(measurements[0]!.writes).toBe(measurements[1]!.writes);
    expect(measurements[0]!.readBytes).toBeLessThan(measurements[1]!.readBytes + 4096);
    expect(measurements[0]!.writeBytes).toBeLessThan(measurements[1]!.writeBytes + 4096);
  } finally { database.close(); }
});
