import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, writeFuseFile } from '@poe-code/safe-fs';
import { createPptxCommandEngine } from '../src/command-engine.js';
import { fixture, xml, tree } from '../../safe-bash-presentation-engine/tests/fixtures/validation.js';
import { storedArchive } from '../../safe-bash-presentation-engine/tests/fixtures/archive.js';
const encode = (value: string) => new TextEncoder().encode(value);
function deck(text: string) {
  const volume = fixture({ 'slide.xml': xml('sld', tree('3', `<p:sp><p:nvSpPr><p:cNvPr id="2"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`)) });
  return storedArchive(Object.entries(volume.toJSON()).map(([path, text]) => ({ name: path.slice(6), bytes: encode(text!) })));
}
for (const mode of ['structural', 'raw', 'text', 'media', 'relationships']) for (const json of [false, true]) for (const same of [false, true]) it(`streams ${mode} diff, json=${json}, equal=${same}`, async () => {
  const left = deck('Before'), right = same ? left : deck('After'), fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, engine = createPptxCommandEngine();
  const args = ['diff', '/left.pptx', '/right.pptx', '--mode', mode, ...(json ? ['--json'] : [])].map(encode), chunks: Uint8Array[] = [];
  const expected = await engine.execute({ args, signal, readInput: async path => path === '/left.pptx' ? left : right });
  const result = await engine.execute({ args, signal, readInput: async () => { throw new Error('buffered input forbidden'); }, streaming: {
    workingStorage: { fs, directory: '/', cacheBytes: 16384 }, openInput: async path => { const bytes = path === '/left.pptx' ? left : right; return { size: bytes.length, async read(p, n) { return bytes.subarray(p, p + n); }, async *stream() { yield bytes; } }; },
    stdout: { async write(bytes) { await Promise.resolve(); expect(bytes.length).toBeLessThanOrEqual(16384); chunks.push(new Uint8Array(bytes)); } }, stderr: { async write() { throw new Error('unexpected diagnostic sink'); } }
  } });
  expect(result.exitCode).toBe(expected.exitCode); expect(Buffer.concat([...chunks, result.stdout]).toString()).toBe(Buffer.from(expected.stdout).toString()); expect(result.stderr).toEqual(expected.stderr);
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});

for (const comparisonMode of ['text', 'structural']) for (const mode of ['success', 'limit', 'sink', 'cancel', 'storage', 'read', 'close'] as const) it(`stages ${comparisonMode} comparison with bounded caller IO and cleanup: ${mode}`, async () => {
  const bytes = deck('Long 😀 &quot; comparison text '.repeat(1200));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(); let written = 0, outstanding = 0, peak = 0, handles = 0;
  const native = fs, createAnonymous = native.createAnonymous!.bind(native), write = native.write!.bind(native), release = native.release.bind(native), read = native.read.bind(native);
  native.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); handles++; return entry; };
  native.write = async (...args) => {
    if (mode === 'storage') throw new Error('injected storage failure');
    const length = args[3].length; written += length; outstanding += length; peak = Math.max(peak, outstanding);
    try { await Promise.resolve(); return await write(...args); } finally { outstanding -= length; }
  };
  native.read = async (...args) => { if (mode === 'read') throw new Error('injected storage read failure'); return read(...args); };
  native.release = async (...args) => { handles--; await release(...args); if (mode === 'close') throw new Error('injected close failure'); };
  const engine = createPptxCommandEngine(mode === 'limit' ? { maxOutputBytes: 1000 } : {}), args = ['diff', '/left.pptx', '/right.pptx', '--mode', comparisonMode, '--json'].map(encode), chunks: Uint8Array[] = [], reused = new Uint8Array(16384);
  const execution = engine.execute({ args, signal: controller.signal, readInput: async () => { throw new Error('buffered input forbidden'); }, streaming: {
    workingStorage: { fs, directory: '/', cacheBytes: 16384 }, openInput: async path => { const input = path === '/left.pptx' ? deck('Before') : bytes; return ({ size: input.length, async read(p, n) { const size = Math.min(n, reused.length, input.length - p); reused.set(input.subarray(p, p + size)); return reused.subarray(0, size); },
      async *stream() { for (let p = 0; p < input.length; p += reused.length) { const size = Math.min(reused.length, input.length - p); reused.set(input.subarray(p, p + size)); yield reused.subarray(0, size); reused.fill(255); } } }); },
    stdout: { async write(bytes) { if (mode === 'sink') throw new Error('injected sink failure'); if (mode === 'cancel') controller.abort(); await Promise.resolve(); expect(bytes.length).toBeLessThanOrEqual(16384); chunks.push(new Uint8Array(bytes)); } }, stderr: { async write() { throw new Error('unexpected diagnostics'); } }
  } });
  if (mode === 'sink') await expect(execution).rejects.toThrow('injected sink failure');
  else if (mode === 'cancel') await expect(execution).rejects.toMatchObject({ code: 'cancelled' });
  else {
    const result = await execution;
    if (mode === 'storage' || mode === 'read' || mode === 'close') { expect(result.exitCode).toBe(2); expect(chunks).toEqual([]); }
    else {
      const expected = await engine.execute({ args, signal: controller.signal, readInput: async path => path === '/left.pptx' ? deck('Before') : bytes });
      expect(result.exitCode).toBe(expected.exitCode); expect(Buffer.concat([...chunks, result.stdout])).toEqual(Buffer.from(expected.stdout));
      expect(written).toBeGreaterThan(16384 * 4); expect(peak).toBeLessThanOrEqual(16384); if (mode === 'limit') expect(chunks).toEqual([]);
    }
  }
  expect(handles).toBe(0); expect(await readFuseDirectory(fs, '/')).toEqual([]);
});

it('routes the default adapter through retained input and cleans caller scratch', async () => {
  const { createPptxCommand } = await import('../src/index.js');
  const { createCommandArguments } = await import('safe-bash-contracts');
  const owner = createMemoryFuseFileSystem(), bytes = deck('Before');
  await writeFuseFile(owner, '/deck.pptx', bytes); await mkdirFusePath(owner, '/scratch'); let retained = 0;
  const fs = owner, native = fs, open = native.open.bind(native);
  native.open = async (...args) => { retained++; return open(...args); };
  const args = createCommandArguments(['diff', '/deck.pptx', '/deck.pptx', '--mode', 'text', '--json']), chunks: Uint8Array[] = [];
  const result = await createPptxCommand().execute({ command: 'pptx', args: args.args, argumentValues: args, cwd: '/', env: { TMPDIR: '/scratch' }, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write(bytes) { chunks.push(new Uint8Array(bytes)); } }, stderr: { async write() { throw new Error('unexpected diagnostic'); } } });
  expect(result.exitCode, Buffer.concat(chunks).toString()).toBe(0); expect(retained).toBeGreaterThan(0);
  expect(JSON.parse(Buffer.concat(chunks).toString())).toMatchObject({ ok: true, data: { equal: true, changes: [] } });
  expect(await readFuseDirectory(owner, '/scratch')).toEqual([]);
});


for (const mode of ['structural', 'raw', 'text', 'media', 'relationships']) it(`reads both inputs before parsing the first for ${mode}`, async () => {
  const engine = createPptxCommandEngine(), fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const args = ['diff', '/bad', '/missing', '--mode', mode, '--json'].map(encode);
  const missing = () => { throw new Error('missing'); };
  const expected = await engine.execute({ args, signal, readInput: async path => path === '/bad' ? encode('invalid') : missing() });
  const result = await engine.execute({ args, signal, readInput: async () => { throw new Error('buffered input forbidden'); }, streaming: {
    workingStorage: { fs, directory: '/' }, openInput: async path => path === '/missing' ? missing() : ({ size: 7, async read(p, n) { return encode('invalid').slice(p, p + n); }, async *stream() { yield encode('invalid'); } }),
    stdout: { async write() { throw new Error('unexpected output'); } }, stderr: { async write() { throw new Error('unexpected diagnostic'); } }
  } });
  expect(result).toEqual(expected); expect(await readFuseDirectory(fs, '/')).toEqual([]);
});
