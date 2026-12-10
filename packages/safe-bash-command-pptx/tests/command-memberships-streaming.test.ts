import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, writeFuseFile } from '@poe-code/safe-fs';
import { createPptxCommandEngine } from '../src/command-engine.js';
import { membershipFixture } from '../../safe-bash-presentation-engine/tests/fixtures/memberships.js';
const encode = (value: string) => new TextEncoder().encode(value);
for (const kind of ['sections', 'shows'] as const) for (const operation of ['list', 'get']) for (const json of [false, true]) for (const mode of ['plain', 'strict', 'empty', 'absent', 'duplicate', 'bad-id', 'missing-name', 'missing-slide', 'repeated-slide', 'foreign', 'multiple', 'multiple-all', 'max-id', 'overflow-id', 'zero-id', 'missing-members', 'extension-identity', 'extension-content', 'member-attributes']) it(`streams ${kind} ${operation}, json=${json}, ${mode}`, async () => {
  const { bytes } = membershipFixture(kind, mode === 'multiple-all' ? 'multiple' : mode), fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, engine = createPptxCommandEngine();
  const args = [kind, operation, '/deck.pptx', ...(json ? ['--json'] : []), ...(mode === 'multiple-all' ? ['--all'] : [])].map(encode), chunks: Uint8Array[] = [];
  const expected = await engine.execute({ args, signal, readInput: async () => bytes });
  if (mode === 'plain' || mode === 'strict') expect(expected.exitCode, Buffer.from(expected.stderr).toString()).toBe(0);
  const result = await engine.execute({ args, signal, readInput: async () => { throw new Error('buffered input forbidden'); }, streaming: {
    workingStorage: { fs, directory: '/', cacheBytes: 16384 }, openInput: async () => ({ size: bytes.length, async read(p, n) { return bytes.subarray(p, p + n); }, async *stream() { yield bytes; } }),
    stdout: { async write(bytes) { await Promise.resolve(); expect(bytes.length).toBeLessThanOrEqual(16384); chunks.push(new Uint8Array(bytes)); } }, stderr: { async write() { throw new Error('unexpected diagnostic sink'); } }
  } });
  expect(result.exitCode).toBe(expected.exitCode); expect(Buffer.concat([...chunks, result.stdout]).toString()).toBe(Buffer.from(expected.stdout).toString()); expect(result.stderr).toEqual(expected.stderr); if (result.exitCode) expect(chunks).toEqual([]);
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});


for (const mode of ['success', 'limit', 'sink', 'cancel', 'storage', 'read', 'close'] as const) it(`stages membership reads with bounded caller IO and cleanup: ${mode}`, async () => {
  const bytes = membershipFixture('shows', 'plain', 'Long 😀 &quot; name '.repeat(2000), '0'.repeat(50000) + '1', 1200).bytes;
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
  const engine = createPptxCommandEngine(mode === 'limit' ? { maxOutputBytes: 1000 } : {}), args = ['shows', 'list', '/deck.pptx', '--json'].map(encode), chunks: Uint8Array[] = [], reused = new Uint8Array(16384);
  const execution = engine.execute({ args, signal: controller.signal, readInput: async () => { throw new Error('buffered input forbidden'); }, streaming: {
    workingStorage: { fs, directory: '/', cacheBytes: 16384 }, openInput: async () => ({ size: bytes.length, async read(p, n) { const size = Math.min(n, reused.length, bytes.length - p); reused.set(bytes.subarray(p, p + size)); return reused.subarray(0, size); },
      async *stream() { for (let p = 0; p < bytes.length; p += reused.length) { const size = Math.min(reused.length, bytes.length - p); reused.set(bytes.subarray(p, p + size)); yield reused.subarray(0, size); reused.fill(255); } } }),
    stdout: { async write(bytes) { if (mode === 'sink') throw new Error('injected sink failure'); if (mode === 'cancel') controller.abort(); await Promise.resolve(); expect(bytes.length).toBeLessThanOrEqual(16384); chunks.push(new Uint8Array(bytes)); } }, stderr: { async write() { throw new Error('unexpected diagnostics'); } }
  } });
  if (mode === 'sink') await expect(execution).rejects.toThrow('injected sink failure');
  else if (mode === 'cancel') await expect(execution).rejects.toMatchObject({ code: 'cancelled' });
  else {
    const result = await execution;
    if (mode === 'storage' || mode === 'read' || mode === 'close') { expect(result.exitCode).toBe(3); expect(chunks).toEqual([]); }
    else {
      const expected = await engine.execute({ args, signal: controller.signal, readInput: async () => bytes });
      expect(result.exitCode).toBe(expected.exitCode); expect(Buffer.concat([...chunks, result.stdout])).toEqual(Buffer.from(expected.stdout));
      expect(written).toBeGreaterThan(16384 * 4); expect(peak).toBeLessThanOrEqual(16384); if (mode === 'limit') expect(chunks).toEqual([]);
    }
  }
  expect(handles).toBe(0); expect(await readFuseDirectory(fs, '/')).toEqual([]);
});

for (const input of ['/deck.pptx', '-']) it(`routes membership input ${input} through the default adapter and cleans caller scratch`, async () => {
  const { createPptxCommand } = await import('../src/index.js');
  const { createCommandArguments } = await import('safe-bash-contracts');
  const owner = createMemoryFuseFileSystem(), bytes = membershipFixture('shows').bytes;
  await writeFuseFile(owner, '/deck.pptx', bytes); await mkdirFusePath(owner, '/scratch'); let retained = 0;
  const fs = owner, native = fs, open = native.open.bind(native);
  native.open = async (...args) => { retained++; return open(...args); };
  const args = createCommandArguments(['shows', 'list', input, '--json']), chunks: Uint8Array[] = [];
  const result = await createPptxCommand().execute({ command: 'pptx', args: args.args, argumentValues: args, cwd: '/', env: { TMPDIR: '/scratch' }, fs, signal: new AbortController().signal,
    stdin: (async function* () { if (input === '-') yield bytes; })(), stdout: { async write(bytes) { chunks.push(new Uint8Array(bytes)); } }, stderr: { async write() { throw new Error('unexpected diagnostic'); } } });
  expect(result.exitCode, Buffer.concat(chunks).toString()).toBe(0); if (input !== '-') expect(retained).toBeGreaterThan(0);
  expect(JSON.parse(Buffer.concat(chunks).toString())).toMatchObject({ ok: true, data: { records: [{ id: '0001', name: 'Group 😀 & text', slides: [1] }] } });
  expect(await readFuseDirectory(owner, '/scratch')).toEqual([]);
});


for (const kind of ['sections', 'shows'] as const) for (const mode of ['exact', 'reordered', 'stale', 'wrong-kind', 'missing', 'malformed', 'slide', 'missing-slide', 'missing-input']) it(`preserves ${kind} selection and input precedence: ${mode}`, async () => {
  const { bytes } = membershipFixture(kind), engine = createPptxCommandEngine(), fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const listed = await engine.execute({ args: [kind, 'list', '/deck.pptx', '--json'].map(encode), signal, readInput: async () => bytes });
  const token = JSON.parse(Buffer.from(listed.stdout).toString()).data.records[0].token as string, location = JSON.parse(token);
  const selected = mode === 'exact' ? token : mode === 'reordered' ? JSON.stringify(Object.fromEntries(Object.entries(location).reverse())) : mode === 'stale' ? JSON.stringify({ ...location, fingerprint: '0'.repeat(64) }) : mode === 'wrong-kind' ? JSON.stringify({ ...location, objectId: 'other:1' }) : mode === 'missing' ? JSON.stringify({ ...location, objectId: kind + ':999' }) : 'invalid';
  const args = [kind, 'get', '/deck.pptx', ...(mode === 'slide' || mode === 'missing-slide' ? ['--slide', mode === 'slide' ? '1' : '99'] : ['--select', selected]), '--json'].map(encode), chunks: Uint8Array[] = [];
  const readInput = async () => { if (mode === 'missing-input') throw new Error('missing input'); return bytes; };
  const expected = await engine.execute({ args, signal, readInput });
  const result = await engine.execute({ args, signal, readInput: async () => { throw new Error('buffered input forbidden'); }, streaming: {
    workingStorage: { fs, directory: '/', cacheBytes: 16384 }, openInput: async () => { await readInput(); return { size: bytes.length, async read(p, n) { return bytes.subarray(p, p + n); }, async *stream() { yield bytes; } }; },
    stdout: { async write(bytes) { chunks.push(new Uint8Array(bytes)); } }, stderr: { async write() { throw new Error('unexpected diagnostic'); } }
  } });
  expect(result.exitCode).toBe(expected.exitCode); expect(Buffer.concat([...chunks, result.stdout])).toEqual(Buffer.from(expected.stdout)); expect(result.stderr).toEqual(expected.stderr);
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});
