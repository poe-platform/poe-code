import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs';
import { createPptxCommandEngine } from '../src/command-engine.js';
import { storedArchive } from '../../safe-bash-presentation-engine/tests/fixtures/archive.js';
import { fixture, xml, tree } from '../../safe-bash-presentation-engine/tests/fixtures/validation.js';
const encode = (text: string) => new TextEncoder().encode(text);
const deck = () => storedArchive(Object.entries(fixture({ 'slide.xml': xml('sld', tree('2')) }).toJSON()).map(([path, text]) => ({ name: path.slice(6), bytes: encode(text!) })));
for (const flags of [['--name', 'Renamed'], ['--hidden', 'true'], ['--hidden', 'false']]) it(`streams slide settings without buffered input: ${flags}`, async () => {
  const bytes = deck(), fs = createMemoryFuseFileSystem(), engine = createPptxCommandEngine(), signal = new AbortController().signal;
  const args = ['slides', 'set', '/deck.pptx', '--slide', '1', ...flags, '--dry-run', '--json'].map(encode);
  const expected = await engine.execute({ args, signal, readInput: async () => bytes }), chunks: Uint8Array[] = [];
  const result = await engine.execute({ args, signal, readInput: async () => { throw new Error('whole input forbidden'); }, streaming: {
    workingStorage: { fs, directory: '/', cacheBytes: 16384 }, openInput: async () => ({ size: bytes.length, async read(p, n) { return bytes.subarray(p, p + n); }, async *stream() { yield bytes; } }),
    stdout: { async write(chunk) { expect(chunk.length).toBeLessThanOrEqual(16384); chunks.push(new Uint8Array(chunk)); } }, stderr: { async write() { throw new Error('unexpected diagnostic sink'); } }
  } });
  expect(result.exitCode).toBe(0);
  const actual = JSON.parse(Buffer.concat([...chunks, result.stdout]).toString());
  const baseline = JSON.parse(new TextDecoder().decode(expected.stdout));
  const normalize = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item) => key === 'fingerprint' && typeof item === 'string' ? '<fingerprint>' : item));
  expect(normalize(actual)).toEqual(normalize(baseline));
  expect(await readFuseDirectory(fs, '/')).toEqual([]);
});

for (const mode of ['new', 'in-place', 'force', 'exists', 'dry-run', 'limit', 'stdout', 'stale', 'write-failure'] as const) it(`default adapter publishes slide settings with retained identity: ${mode}`, async () => {
  const { createPptxCommand } = await import('../src/index.js');
  const { createCommandArguments, toByteSource } = await import('safe-bash-contracts');
  const { readPackage } = await import('safe-bash-presentation-engine/package-reader');
  const bytes = deck(), owner = createMemoryFuseFileSystem(), chunks: Uint8Array[] = [];
  await writeFuseFile(owner, '/input.pptx', bytes);
  if (mode === 'force' || mode === 'exists') await writeFuseFile(owner, '/output.pptx', encode('old'));
  const native = owner;
  let written = 0, outstanding = 0, peak = 0;
  const fs = { ...native, async publish(...args: Parameters<NonNullable<typeof native.publish>>) {
    const source = args[2];
    args[2] = { async *[Symbol.asyncIterator]() {
      for await (const chunk of source) {
        outstanding += chunk.length; peak = Math.max(peak, outstanding);
        try {
          await Promise.resolve();
          if (mode === 'write-failure') throw new Error('injected output failure');
          if (mode === 'stale' && written === 0) await writeFuseFile(owner, '/input.pptx', encode('changed'));
          yield chunk; written += chunk.length;
        } finally { outstanding -= chunk.length; }
      }
    } };
    return native.publish!(...args);
  } };
  const inPlace = mode === 'in-place' || mode === 'stale';
  const args = createCommandArguments(['slides', 'set', '/input.pptx', '--slide', '1', '--name', 'Renamed',
    ...(inPlace ? ['--in-place'] : ['--output', mode === 'stdout' ? '-' : '/output.pptx']),
    ...(mode === 'force' ? ['--force'] : []), ...(mode === 'dry-run' ? ['--dry-run'] : []),
    ...(mode === 'limit' ? ['--limit', 'maxOutputBytes=10'] : []), ...(mode === 'stdout' ? [] : ['--json'])]);
  const result = await createPptxCommand().execute({ command: 'pptx', args: args.args, argumentValues: args,
    cwd: '/', env: {}, fs, stdin: toByteSource(''), signal: new AbortController().signal,
    stdout: { async write(chunk) { expect(chunk.length).toBeLessThanOrEqual(16384); chunks.push(new Uint8Array(chunk)); } },
    stderr: { async write(chunk) { chunks.push(new Uint8Array(chunk)); } } });
  const failure = ['exists', 'limit', 'stale', 'write-failure'].includes(mode);
  expect(result.exitCode, Buffer.concat(chunks).toString()).toBe(mode === 'limit' ? 4 : mode === 'stale' ? 1 : failure ? 3 : 0);
  expect(outstanding).toBe(0); expect(peak).toBeLessThanOrEqual(16384);
  if (mode === 'new' || mode === 'force' || mode === 'in-place' || mode === 'stdout') {
    const output = mode === 'stdout' ? Buffer.concat(chunks) : await readFuseFile(owner, inPlace ? '/input.pptx' : '/output.pptx');
    const archive = await readPackage(output);
    expect(new TextDecoder().decode(archive.get('/slide.xml'))).toContain('name="Renamed"');
    if (mode !== 'stdout') expect(JSON.parse(Buffer.concat(chunks).toString()).data.outputs[0].bytes).toBe(output.length);
  } else if (mode === 'exists') expect(await readFuseFile(owner, '/output.pptx')).toEqual(encode('old'));
  else expect((await readFuseDirectory(owner, '/')).map(entry => entry.name)).not.toContainEqual(encode('output.pptx'));
  if (mode !== 'in-place') expect(await readFuseFile(owner, '/input.pptx')).toEqual(mode === 'stale' ? encode('changed') : bytes);
  expect(['input.pptx', 'output.pptx'].map(encode)).toEqual(expect.arrayContaining((await readFuseDirectory(owner, '/')).map(entry => entry.name)));
});
