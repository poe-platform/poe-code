import { expect, it, vi } from 'vitest';
import { createStoredZipArchive } from '@poe-code/office-package/zip-sync';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs/core';
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from '@poe-code/spreadsheet-engine';
import { parseXmlStream } from '@poe-code/safe-fs/xml';
import { createWorksheetStorage } from './worksheet-storage.js';
import { readXlsx } from './xlsx.js';

const stagedBytes = vi.hoisted(() => [] as number[]);
vi.mock('./worksheet-storage.js', async original => {
  const actual = await original<typeof import('./worksheet-storage.js')>();
  return { ...actual, createWorksheetStorage(context: CapabilityContext, accepts: (namespace: string) => boolean) {
    let allocated = 0;
    const store = actual.createWorksheetStorage({ ...context, createWorkingStorage() {
      const storage = context.createWorkingStorage!();
      return { ...storage, allocate(length) { allocated += length; return storage.allocate(length); } };
    } }, accepts);
    return { ...store, async stage(...args: Parameters<typeof store.stage>) {
      const before = allocated, accepted = await store.stage(...args);
      if (accepted) stagedBytes.push(allocated - before);
      return accepted;
    } };
  } };
});

const context: CapabilityContext = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: 'C', timezone: 'UTC' } };
const transitional = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

it.each([false, true])('reuses unchanged recognized rows and stores filtered or normalized rows (strict: %s)', async strict => {
  const ns = strict ? 'http://purl.oclc.org/ooxml/spreadsheetml/main' : transitional;
  const parts = {
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s" Type="${rel}/worksheet" Target="sheet.xml"/></Relationships>`,
    'xl/sheet.xml': `<worksheet xmlns="${ns}" xmlns:p="urn:outer" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="p"><sheetData>before<!--keep-->
      <row r="1" p:flag="retained"><c r="A1" t="inlineStr"><is><t>é😀</t></is></c></row>between<![CDATA[rows]]>
      <row r="2"><p:unknown xmlns:p="urn:inner"><p:child/></p:unknown><c r="A2"><v>42</v></c><bad/></row>
      <p:row r="99"><p:c/></p:row>
      <s:row xmlns:s="${ns}" xmlns:p="urn:shadow" r="3" p:flag="shadow"><s:c r="A3"><s:v>7</s:v></s:c></s:row>tail
    </sheetData></worksheet>`
  };
  const bytes = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const original = bytes.slice(), expectedDiagnostics: unknown[] = [], actualDiagnostics: unknown[] = [];
  const expected = await readXlsx(bytes, { ...context, async diagnostic(event) { expectedDiagnostics.push(event); } });
  const fs = createMemoryFuseFileSystem();
  const engine = createEngine({ workingFiles: { fs, directory: '/' }, codecs: [{ id: 'fixture', description: '', extensions: [], async readSource(source, ctx) {
    stagedBytes.length = 0;
    const actual = await readXlsx(source, { ...ctx, async diagnostic(event) { actualDiagnostics.push(event); } });
    expect(actual).toEqual(expected);
    expect(actual.sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: 'string', value: 'é😀' }, { kind: 'number', value: 42 }, { kind: 'number', value: 7 }
    ]);
    expect(stagedBytes).toHaveLength(3);
    expect(stagedBytes[1]).toBeGreaterThan(100); // Rejected descendants require a changed row.
    if (strict) expect(stagedBytes.every(length => length > 100)).toBe(true);
    else {
      expect(stagedBytes[0]).toBeLessThan(32);
      expect(stagedBytes[2]).toBeLessThan(32);
    }
    return { sheets: [] };
  } }] });
  try { await engine.readWorkbook({ kind: 'range', source: { size: bytes.length, async read(at, count) { return bytes.subarray(at, at + count); } } }, { importType: 'fixture' }, { signal: context.signal }); }
  finally { await engine.dispose(); }
  expect(actualDiagnostics).toEqual(expectedDiagnostics);
  expect(actualDiagnostics).toHaveLength(1);
  expect(bytes).toEqual(original);
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});

it('restores raw XML after mixed row reuse, replacement and filtering', async () => {
  const xml = `<worksheet xmlns="${transitional}" xmlns:p="urn:outer" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><sheetData>before<![CDATA[mid]]><!--keep-->
    <row r="1" mc:Ignorable="p" mc:PreserveAttributes="p:flag" p:flag="keep"><p:unknown>é😀<p:child xmlns:p="urn:inner" mc:ProcessContent="p:item"><p:item/></p:child>after</p:unknown></row>between
    <row r="2"><c><v>42</v></c><p:unknown/></row>after second
    <row r="3"/>tail
  </sheetData><sheetData>empty<row r="4"/>end</sheetData></worksheet>`;
  const expected = await parseXmlStream([xml]), fs = createMemoryFuseFileSystem();
  const engine = createEngine({ workingFiles: { fs, directory: '/' }, codecs: [{ id: 'fixture', description: '', extensions: [], async readSource(_source, ctx) {
    const store = createWorksheetStorage(ctx, namespace => namespace === transitional);
    const root = await parseXmlStream([xml], { streamElements: store.streamElements });
    const parent = root.children[0]!, normalized = { ...parent };
    const first = expected.children[0]!.children[0]!, second = expected.children[0]!.children[1]!;
    const changed = { ...second, content: second.content.slice(0, 1), children: second.children.slice(0, 1) };
    let ordinal = 0;
    for await (const row of store.children(parent)) {
      if (ordinal === 0) await store.stage(parent, row);
      if (ordinal === 1) await store.stage(parent, changed);
      ordinal++;
    }
    store.complete(parent, normalized);
    const empty = root.children[1]!;
    for await (const row of store.children(empty)) expect(row.localName).toBe('row');
    store.complete(empty, empty);
    const rows = []; for await (const row of store.rows(normalized)) rows.push(row);
    expect(rows).toEqual([first, changed]);
    (rows[0]!.namespaces as Map<string, string>).set('p', 'mutated');
    expect((await store.rows(normalized).next()).value).toEqual(first);
    expect((await store.rows(empty).next()).done).toBe(true);
    expect(await store.restore(root)).toEqual(expected);
    return { sheets: [] };
  } }] });
  try { await engine.readWorkbook({ kind: 'range', source: { size: 0, async read() { return new Uint8Array(); } } }, { importType: 'fixture' }, { signal: context.signal }); }
  finally { await engine.dispose(); }
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});
