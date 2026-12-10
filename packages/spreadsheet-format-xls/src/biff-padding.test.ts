import { expect, it } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { readBiffRecords } from "./biff-binary.js";
import { createBiffRecordStore } from "./biff-record-storage.js";

const complete = Uint8Array.of(9, 2, 4, 0, 0, 3, 16, 0, 10, 0, 0, 0);
const context = { signal: new AbortController().signal, limits: { inputBytes: 1000 } };
const cases = [
  ...[0, 1, 2, 3, 4].map(count => ({ name: `${count} zero bytes`, tail: new Uint8Array(count), valid: true })),
  ...[[1], [0, 1], [0, 0, 1], [10], [10, 0], [10, 0, 0], [10, 0, 1, 0]].map(tail => ({
    name: `malformed tail ${tail}`, tail: Uint8Array.from(tail), valid: false
  }))
];

it.each(cases)('materialized records: $name', ({ tail, valid }) => {
  const bytes = Uint8Array.from([...complete, ...tail]);
  if (valid) expect(readBiffRecords(bytes, context)).toEqual(readBiffRecords(complete, context));
  else expect(() => readBiffRecords(bytes, context)).toThrow('truncated binary data');
});

it.each(cases)('range records: $name', async ({ tail, valid }) => {
  const bytes = Uint8Array.from([...complete, ...tail]), fs = createMemoryFuseFileSystem();
  const engine = createEngine({ workingFiles: { fs, directory: '/' }, codecs: [{
    id: 'fixture', description: 'fixture', extensions: [], async readSource(source, ctx) {
      const records = await createBiffRecordStore(source, ctx);
      expect(records.length).toBe(2);
      for (const [index, record] of readBiffRecords(complete, context).entries()) expect(await records.get(index)).toEqual(record);
      await records.close(); return { sheets: [] };
    }
  }] });
  try {
    const result = engine.readWorkbook({ kind: 'range', source: { size: bytes.length, async read(position, length) {
      // Exercise short backend reads, including the final padding.
      return bytes.subarray(position, position + Math.min(length, 1));
    } } }, { importType: 'fixture' }, { signal: context.signal });
    if (valid) await result;
    else await expect(result).rejects.toThrow('truncated binary data');
  } finally { await engine.dispose(); }
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});
