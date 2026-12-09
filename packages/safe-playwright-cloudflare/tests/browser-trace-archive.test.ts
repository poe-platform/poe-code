import { mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, test, onTestFinished } from 'vitest';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createZipCodec } from '@poe-code/office-package/zip';
import { validateTraceLimits } from '../src/browser-trace-budget.js';
import { writeTraceArchive } from '../src/browser-trace-archive.js';

test('exports admitted trace files and source names through the supplied VFS without Buffer', async () => {
  const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, '/trace');
  await writeFuseFile(fs, '/trace/events', new TextEncoder().encode('trace\n'));
  await writeFuseFile(fs, '/source.ts', new TextEncoder().encode('export {};'));
  const limits = {maxBytes: 4096, maxFiles: 8, maxArchiveBytes: 4096};
  const original = globalThis.Buffer;
  Reflect.deleteProperty(globalThis, 'Buffer');
  try {
    await writeTraceArchive({ fs, entries: [{name: 'trace.trace', value: '/trace/events'}], zipFile: '/archive.zip',
      calls: [{id: 1, stack: [{file: '/source.ts', line: 1}]}], includeSources: true, limits,
      signal: new AbortController().signal, admitInput() {} });
  } finally { globalThis.Buffer = original; }
  const bytes = await readFuseFile(fs, '/archive.zip');
  const codec = createZipCodec();
  const zipLimits = {maxArchiveBytes: 4096, maxEntryBytes: 4096, maxTotalBytes: 4096, maxMembers: 8,
    maxPathBytes: 65535, maxDepth: 32, maxPaxBytes: 65535, maxTextBytes: 65535, chunkSize: 65536};
  const signal = new AbortController().signal;
  const archive = await codec.readZipArchive(bytes, zipLimits, signal);
  expect(archive.entries.map(entry => entry.name)).toEqual(['trace.trace', 'trace.stacks',
    'resources/src@' + Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode('/source.ts'))), byte => byte.toString(16).padStart(2, '0')).join('') + '.txt']);
  let source = '';
  for await (const chunk of codec.decodeZipEntry(archive.entries[2]!, zipLimits, signal)) source += new TextDecoder().decode(chunk);
  expect(source).toBe('export {};');
});

test.each([undefined, Infinity, 2])('honors trace archive path limits %s', async maxPathBytes => {
  const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, '/events', new TextEncoder().encode('trace'));
  const writing = writeTraceArchive({fs, entries: [{name: 'trace.trace', value: '/events'}], zipFile: '/archive.zip', calls: [], includeSources: false,
    limits: {maxBytes: Infinity, maxFiles: Infinity, maxArchiveBytes: Infinity, ...(maxPathBytes === undefined ? {} : {maxPathBytes})}, signal: new AbortController().signal, admitInput() {}});
  if (maxPathBytes === 2) await expect(writing).rejects.toThrow(/limit/);
  else await expect(writing).resolves.toBeUndefined();
});

test.each(['maxPathBytes', 'maxDepth', 'maxPaxBytes', 'maxTextBytes'] as const)('validates optional trace %s', key => {
  expect(validateTraceLimits()[key]).toBe(Infinity);
  expect(validateTraceLimits({[key]: Infinity})[key]).toBe(Infinity);
  expect(validateTraceLimits({[key]: 2})[key]).toBe(2);
  for (const value of [0, -1, NaN, -Infinity, 1.5]) expect(() => validateTraceLimits({[key]: value})).toThrow(TypeError);
});

test("trace export read failure wins over handle cleanup failure", async () => {
  const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/trace", Uint8Array.of(1));
  const failure = new Error("read failed"), cleanup = new Error("release failed");
  const release = fs.release.bind(fs);
  fs.read = async () => { throw failure; };
  fs.release = async (...args) => { await release(...args); throw cleanup; };
  await expect(writeTraceArchive({ fs, entries: [{ name: "trace", value: "/trace" }], zipFile: "/out.zip", calls: [], includeSources: false,
    limits: { maxBytes: 1000, maxFiles: 10, maxArchiveBytes: 1000 }, signal: new AbortController().signal, admitInput() {} })).rejects.toBe(failure);
});
