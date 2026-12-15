import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs';
import { buildSelectionIndex, readSelectionIndex } from './selectors.js';
import { openRetainedPresentationIndex, stageRetainedInspection } from './retained-inspection.js';
import * as retainedXml from './retained-xml-document.js';
import * as retainedStyles from './retained-text-styles.js';
import { openRetainedText } from './retained-text.js';
import { resourceContext } from './resource-limits.js';
import { observeAnonymousFiles } from '../tests/fixtures/native-storage.js';
import { streamJson } from './retained-output.js';
import { readPresentationText } from './text-reading.js';
import { storedArchive } from '../tests/fixtures/archive.js';
import { fixture, read, xml, tree, rels, a, ct } from '../tests/fixtures/validation.js';

const fingerprint = 'a'.repeat(64);
afterEach(() => vi.restoreAllMocks());

function deck(count: number, chains = 1, overrides = false) {
  const changes: Record<string, string> = {
    'main.xml': xml('presentation', `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="master"/></p:sldMasterIdLst><p:sldIdLst>${Array.from({ length: count }, (_, i) => `<p:sldId id="${256 + i}" r:id="slide${i}"/>`).join('')}</p:sldIdLst>`),
    '_rels/main.xml.rels': rels([['master', 'slideMaster', 'master.xml'], ...Array.from({ length: count }, (_, i) => [`slide${i}`, 'slide', `slide${i}.xml`])]),
    '_rels/master.xml.rels': rels([['layout', 'slideLayout', 'layout.xml'], ['theme', 'theme', 'theme.xml']]),
    'theme.xml': `<a:theme xmlns:a="${a}"><a:themeElements><a:fontScheme><a:majorFont><a:latin typeface="Shared Font"/></a:majorFont></a:fontScheme></a:themeElements></a:theme>`
  };
  for (let chain = 0; chain < chains; chain++) {
    const suffix = chain ? String(chain) : '';
    changes[`layout${suffix}.xml`] = xml('sldLayout', tree('2', `<p:sp><p:nvSpPr><p:cNvPr id="3"/><p:nvPr><p:ph type="body" idx="7"/></p:nvPr></p:nvSpPr><p:txBody><a:lstStyle><a:lvl1pPr><a:defRPr lang="chain-${chain}"/></a:lvl1pPr></a:lstStyle></p:txBody></p:sp>`));
    changes[`master${suffix}.xml`] = xml('sldMaster', tree() + `<p:clrMap/><p:sldLayoutIdLst><p:sldLayoutId id="${2147483649 + chain}" r:id="layout"/></p:sldLayoutIdLst>`);
    changes[`theme${suffix}.xml`] = changes['theme.xml']!.replace('Shared Font', chain ? `Font ${chain}` : 'Shared Font');
    changes[`_rels/layout${suffix}.xml.rels`] = rels([['master', 'slideMaster', `master${suffix}.xml`], ...(overrides ? [['override', 'themeOverride', `layout-theme${suffix}.xml`]] : [])]);
    changes[`_rels/master${suffix}.xml.rels`] = rels([['layout', 'slideLayout', `layout${suffix}.xml`], ['theme', 'theme', `theme${suffix}.xml`], ...(overrides ? [['override', 'themeOverride', `master-theme${suffix}.xml`]] : [])]);
    for (const layer of ['slide', 'layout', 'master']) if (overrides) changes[`${layer}-theme${suffix}.xml`] = `<a:themeOverride xmlns:a="${a}"><a:fontScheme><a:majorFont><a:latin typeface="${layer} ${chain}"/></a:majorFont></a:fontScheme></a:themeOverride>`;
  }
  for (let i = 0; i < count; i++) {
    const suffix = i % chains ? String(i % chains) : '';
    changes[`slide${i}.xml`] = xml('sld', tree('2', `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Text"/><p:nvPr><p:ph type="body" idx="7"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:rPr b="${i % 2}" i="${(i + 1) % 2}" sz="${1000 + i * 100}"><a:latin typeface="+mj-lt"/></a:rPr><a:t>Slide ${i}</a:t></a:r></a:p></p:txBody></p:sp>`));
    changes[`_rels/slide${i}.xml.rels`] = rels([['layout', 'slideLayout', `layout${suffix}.xml`], ...(overrides ? [['override', 'themeOverride', `slide-theme${suffix}.xml`]] : [])]);
  }
  const volume = fixture(changes);
  const types = volume.readFileSync('/deck/[Content_Types].xml', 'utf8') as string;
  volume.writeFileSync('/deck/[Content_Types].xml', types.replace('</Types>', `${Array.from({ length: count }, (_, i) => `<Override PartName="/slide${i}.xml" ContentType="${ct}slide+xml"/>`).join('')}</Types>`));
  return read(volume);
}

function archiveOf(reader: ReturnType<typeof read>) {
  const reads = new Map<string, number>();
  const sources = new WeakMap<object, string>();
  return {
    reads, sources,
    async *parts() { yield* reader.names; },
    async has(part: string) { return reader.has(part); },
    async byteLength(part: string) { return reader.get(part).length; },
    read(part: string) {
      const source = (async function* () { reads.set(part, (reads.get(part) ?? 0) + 1); yield reader.get(part); })();
      sources.set(source, part); return source;
    }
  };
}

it('parses repeated shared style parts a constant number of times while preserving complete selected and full output', async () => {
  let baseline: number[] | undefined;
  for (const count of [1, 3]) for (const selection of [{}, { slide: 1 }]) {
    const reader = deck(count), archive = archiveOf(reader), fs = createMemoryFuseFileSystem();
    const index = buildSelectionIndex(reader, fingerprint), records = selection.slide ? index.slides.slice(0, 1) : index.slides;
    const expected = JSON.stringify({ version: 1, operation: 'inspect', ok: true, data: { fingerprint, records, inventory: index.inventory }, warnings: [], errors: [], affected: 0, locations: records.map(record => record.location) }) + '\n';
    const staged = await stageRetainedInspection(archive, fingerprint, selection, { workingStorage: { fs, directory: '/', cacheBytes: 16384 } }, { json: true, maxOutputBytes: 1000000 });
    const chunks: Uint8Array[] = [];
    try { await staged.write({ async write(bytes) { chunks.push(new Uint8Array(bytes)); } }); }
    finally { await staged.close(); }
    expect(Buffer.concat(chunks).toString()).toBe(expected);
    expect(index.inventory.textStyles.map(record => ({ bold: record.properties.bold.value, italic: record.properties.italic.value, size: record.properties.size.value, font: record.properties.latin.value }))).toEqual(Array.from({ length: count }, (_, i) => ({ bold: Boolean(i % 2), italic: Boolean((i + 1) % 2), size: 10 + i, font: 'Shared Font' })));
    expect(await readFuseDirectory(fs, '/')).toEqual([]);
    const sharedReads = ['/main.xml', '/layout.xml', '/master.xml', '/theme.xml'].map(part => archive.reads.get(part)!);
    baseline ??= sharedReads;
    expect(sharedReads).toEqual(baseline);
  }
});

async function collected(source: AsyncIterable<Uint8Array>) {
  const chunks = []; for await (const bytes of source) chunks.push(Buffer.from(bytes));
  return Buffer.concat(chunks).toString();
}

for (const overrides of [false, true]) it(`preserves complete output across alternating inheritance chains and overrides: ${overrides}`, async () => {
  const reader = deck(4, 2, overrides), fs = createMemoryFuseFileSystem();
  const expected = buildSelectionIndex(reader, fingerprint);
  const index = await openRetainedPresentationIndex(archiveOf(reader), fingerprint, { workingStorage: { fs, directory: '/', cacheBytes: 16384 } });
  try { expect(await collected(streamJson(index.inventory))).toBe(JSON.stringify(expected.inventory)); }
  finally { await index.close(); await index.close(); }
  expect(expected.inventory.textStyles.map(record => record.properties.language.value)).toEqual(['chain-0', 'chain-1', 'chain-0', 'chain-1']);
  expect(expected.inventory.textStyles.map(record => record.properties.latin.value)).toEqual(overrides ? ['slide 0', 'slide 1', 'slide 0', 'slide 1'] : ['Shared Font', 'Font 1', 'Shared Font', 'Font 1']);
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});

it('preserves complete full and selected text reads with reused style documents', async () => {
  const reader = deck(3, 2, true), fs = createMemoryFuseFileSystem();
  const bytes = storedArchive(reader.names.map(name => ({ name: name.slice(1), bytes: reader.get(name) })));
  const context = resourceContext({}), index = await readSelectionIndex(bytes, context);
  for (const options of [{}, { select: { kind: 'slide' as const, position: { coordinateSystem: 'one-based' as const, value: 1 } } }]) {
    const expected = await readPresentationText(bytes, options, context);
    const result = await openRetainedText(archiveOf(reader), index.fingerprint, options, { workingStorage: { fs, directory: '/', cacheBytes: 16384 } });
    try {
      const actual = JSON.parse(await collected(streamJson({ text: result.text, order: 'structural', segments: result.segments() })));
      expect(actual).toEqual(expected);
    } finally { await result.close(); }
  }
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});

it('bounds live shared documents and closes every shared document exactly once through eviction', async () => {
  const reader = deck(4, 3, true), archive = archiveOf(reader), fs = createMemoryFuseFileSystem();
  const open = retainedXml.openRetainedXmlDocument;
  const documents: { part: string; close: ReturnType<typeof vi.fn>; live: boolean }[] = [];
  let peak = 0;
  vi.spyOn(retainedXml, 'openRetainedXmlDocument').mockImplementation(async (source, settings) => {
    const document = await open(source, settings), part = archive.sources.get(source) ?? '';
    const state = { part, close: vi.fn(async () => { state.live = false; await document.close(); }), live: true };
    documents.push(state);
    peak = Math.max(peak, documents.filter(item => item.live && !item.part.startsWith('/slide') && item.part !== '').length);
    return { ...document, close: state.close };
  });
  const styles = retainedStyles.openRetainedTextStyles;
  const borrowed = new Set<retainedXml.RetainedXmlDocument>();
  vi.spyOn(retainedStyles, 'openRetainedTextStyles').mockImplementation(async (input, settings) => {
    for (const value of Object.values(input)) if ('document' in value) borrowed.add(value.document);
    const result = await styles(input, settings);
    return { ...result, async close() {
      await result.close();
      for (const value of Object.values(input)) if ('document' in value) expect(value.document.close).not.toHaveBeenCalled();
    } };
  });
  const index = await openRetainedPresentationIndex(archive, fingerprint, { workingStorage: { fs, directory: '/', cacheBytes: 16384 } });
  try { expect(await collected(streamJson(index.inventory))).toBe(JSON.stringify(buildSelectionIndex(reader, fingerprint).inventory)); }
  finally { await index.close(); await index.close(); }
  expect(borrowed.size).toBeGreaterThan(8);
  expect(peak).toBeLessThanOrEqual(10); // Eight cached layers plus temporary admission documents.
  for (const document of borrowed) expect(document.close).toHaveBeenCalledTimes(1);
  expect(documents.every(document => !document.live)).toBe(true);
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});

for (const mode of ['malformed', 'compatibility', 'cancel', 'source', 'storage', 'close'] as const) it(`retires borrowed documents and spills after ${mode} failure before selected output`, async () => {
  const reader = deck(2, 2, true), get = reader.get.bind(reader);
  reader.get = part => {
    if (part === '/slide-theme1.xml' && mode === 'malformed') return new TextEncoder().encode('<broken>');
    if (part === '/slide-theme1.xml' && mode === 'compatibility') return new TextEncoder().encode(`<a:themeOverride xmlns:a="${a}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:x="urn:unsupported" mc:MustUnderstand="x"/>`);
    if (part === '/theme.xml') return new TextEncoder().encode(new TextDecoder().decode(get(part)).replace('Shared Font', 'F'.repeat(18000)));
    return get(part);
  };
  const archive = archiveOf(reader), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const open = retainedXml.openRetainedXmlDocument, styles = retainedStyles.openRetainedTextStyles;
  const borrowed = new Set<retainedXml.RetainedXmlDocument>();
  const closed: ReturnType<typeof vi.fn>[] = [];
  let handles = 0, writes = 0, secondSlide = false;
  observeAnonymousFiles(fs, handle => {
    handles++;
    return new Proxy(handle, { get(target, key) {
      if (key === 'release') return async (...args: Parameters<typeof handle.release>) => { handles--; return handle.release(...args); };
      if (key === 'write') return async (...args: Parameters<typeof handle.write>) => { writes++; if (secondSlide && mode === 'storage') throw new Error('injected storage failure'); return handle.write(...args); };
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
  });
  vi.spyOn(retainedXml, 'openRetainedXmlDocument').mockImplementation(async (source, settings) => {
    if (borrowed.size && archive.sources.get(source) === '/slide1.xml') {
      if (mode === 'source') throw new Error('injected source failure');
      if (mode === 'cancel') controller.abort();
    }
    const document = await open(source, settings);
    const close = vi.fn(async () => { await document.close(); if (mode === 'close' && borrowed.has(result)) throw new Error('injected close failure'); });
    const result = { ...document, close }; closed.push(close); return result;
  });
  vi.spyOn(retainedStyles, 'openRetainedTextStyles').mockImplementation(async (input, settings) => {
    secondSlide = input.slide.part === '/slide1.xml';
    for (const value of Object.values(input)) if ('document' in value) borrowed.add(value.document);
    return styles(input, settings);
  });
  let expectedCode = mode === 'cancel' ? 'cancelled' : 'io-failure';
  if (mode === 'malformed' || mode === 'compatibility') {
    try { buildSelectionIndex(reader, fingerprint); throw new Error('Expected invalid shared XML'); }
    catch (error) { expect(error).toHaveProperty('code'); expectedCode = (error as { code: string }).code; }
  }
  await expect(stageRetainedInspection(archive, fingerprint, { slide: 1 }, { signal: controller.signal, workingStorage: { fs, directory: '/', cacheBytes: 16384 } }, { json: true, maxOutputBytes: 1000000 })).rejects.toMatchObject({ code: expectedCode });
  expect(borrowed.size).toBeGreaterThan(0);
  for (const document of borrowed) expect(document.close).toHaveBeenCalledTimes(1);
  for (const close of closed) expect(close).toHaveBeenCalled();
  expect(writes).toBeGreaterThan(0);
  expect(handles).toBe(0);
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});
