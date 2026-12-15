import { expect, it, vi } from 'vitest';
import { createStoredZipArchive } from '@poe-code/office-package/zip-sync';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs/core';
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from '@poe-code/spreadsheet-engine';
import { readXlsx } from './xlsx.js';

const staged = vi.hoisted(() => [] as { allocated: number; written: number }[]);
vi.mock('./shared-string-storage.js', async original => {
  const actual = await original<typeof import('./shared-string-storage.js')>();
  return { ...actual, createSharedStringStorage(context: CapabilityContext, accepts: (namespace: string) => boolean) {
    let allocated = 0, written = 0;
    const store = actual.createSharedStringStorage({ ...context, createWorkingStorage() {
      const storage = context.createWorkingStorage!();
      return { ...storage,
        allocate(length) { allocated += length; return storage.allocate(length); },
        async write(position, bytes) { written += bytes.length; await storage.write(position, bytes); }
      };
    } }, accepts);
    return { ...store, async stage(...args: Parameters<typeof store.stage>) {
      const beforeAllocated = allocated, beforeWritten = written, accepted = await store.stage(...args);
      if (accepted) staged.push({ allocated: allocated - beforeAllocated, written: written - beforeWritten });
      return accepted;
    } };
  } };
});

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: 'C', timezone: 'UTC' } };
const transitional = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const strictNamespace = 'http://purl.oclc.org/ooxml/spreadsheetml/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

it.each([false, true].flatMap(strict => [false, true].map(utf16 => ({ strict, utf16 }))))(
  'reuses unchanged shared strings and stores filtered or normalized nodes (strict: $strict, UTF-16: $utf16)', async ({ strict, utf16 }) => {
  const ns = strict ? strictNamespace : transitional;
  const parts = {
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s" Type="${rel}/worksheet" Target="sheet.xml"/><Relationship Id="strings" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    'xl/sharedStrings.xml': `<sst xmlns="${ns}" xmlns:p="urn:outer">
      <si p:flag="retained"><r><rPr><b/></rPr><t>é😀</t></r><t><![CDATA[tail]]></t></si>
      <si><r><rPr><bad:b xmlns:bad="urn:unrecognized"/></rPr><t>filtered</t></r><bad/></si>
      <si xmlns:s="${strictNamespace}" s:flag="normalized"><t>attribute</t></si>
      <p:si><p:t>ignored</p:t></p:si>
      <s:si xmlns:s="${ns}" xmlns:p="urn:shadow" p:flag="shadow"><s:t>last_x0041_</s:t></s:si>
    </sst>`,
    'xl/sheet.xml': `<worksheet xmlns="${ns}"><sheetData>` + [3, 2, 1, 0].map((ordinal, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>${ordinal}</v></c></row>`).join('') + '</sheetData></worksheet>'
  };
  const bytes = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name,
    utf16 && name === 'xl/sharedStrings.xml' ? Buffer.from('\ufeff' + text, 'utf16le') : new TextEncoder().encode(text)])));
  const original = bytes.slice(), expectedDiagnostics: unknown[] = [], actualDiagnostics: unknown[] = [];
  const expected = await readXlsx(bytes, { ...context, async diagnostic(event) { expectedDiagnostics.push(event); } });
  const fs = createMemoryFuseFileSystem();
  const engine = createEngine({ workingFiles: { fs, directory: '/' }, codecs: [{ id: 'fixture', description: '', extensions: [], async readSource(source, ctx) {
    staged.length = 0;
    const actual = await readXlsx(source, { ...ctx, async diagnostic(event) { actualDiagnostics.push(event); } });
    expect(actual).toEqual(expected);
    expect(actual.sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: 'string', value: 'lastA' }, { kind: 'string', value: 'attribute' },
      { kind: 'string', value: 'filtered' }, { kind: 'string', value: 'é😀tail' }
    ]);
    expect(staged).toHaveLength(4);
    for (const ordinal of strict ? [0, 1, 2, 3] : [1, 2]) {
      expect(staged[ordinal]!.allocated).toBeGreaterThan(100);
      expect(staged[ordinal]!.written).toBeGreaterThan(100);
    }
    if (!strict) for (const ordinal of [0, 3]) expect(staged[ordinal]).toEqual({ allocated: 0, written: 0 });
    return { sheets: [] };
  } }] });
  try { await engine.readWorkbook({ kind: 'range', source: { size: bytes.length, async read(at, count) { return bytes.subarray(at, at + count); } } }, { importType: 'fixture' }, { signal: context.signal }); }
  finally { await engine.dispose(); }
  expect(actualDiagnostics).toEqual(expectedDiagnostics);
  expect(actualDiagnostics).toHaveLength(1);
  expect(bytes).toEqual(original);
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});
