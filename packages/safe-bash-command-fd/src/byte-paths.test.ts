import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FsError, createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile, type FuseFileSystem } from '@poe-code/safe-fs/runtime-core';
import { getCommandArguments, type CommandContext } from 'safe-bash-contracts';
import { createFdCommand } from './index.js';

const encoder = new TextEncoder();
const raw = (text: string) => Uint8Array.from(text, character => character.charCodeAt(0));

for (const flags of [[], ['-g', '*.txt'], ['-F', '.txt'], ['\\.txt$'], ['-t', 'f', '-S', '0b']]) {
  test(`non-UTF-8 directory and file names survive traversal: ${flags.join(' ')}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/work');
    await mkdirFusePath(fs, '/work/ÿ');
    await writeFuseFile(fs, '/work/ÿ/þ.txt', new Uint8Array());
    await writeFuseFile(fs, '/work/valid.txt', new Uint8Array());
    await writeFuseFile(fs, '/work/\uFFFD.txt', new Uint8Array());
    const stdout: number[] = []; let stderr = '';
    const result = await createFdCommand().execute({ command: 'fd', args: ['-I', '-0', ...flags], cwd: '/work', env: {}, fs: byteNames(fs),
      signal: new AbortController().signal, stdin: (async function*(){})(),
      stdout: {async write(bytes) {stdout.push(...bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    const expected = [
      ...encoder.encode('./valid.txt\0'),
      ...(flags.length ? [] : raw('./\xff/\0')),
      ...raw('./\xff/\xfe.txt\0'),
      ...encoder.encode('./\uFFFD.txt\0'),
    ];
    // fd does not promise traversal order; compare the raw NUL-delimited paths.
    const split = (bytes: number[]) => Buffer.from(bytes).toString('hex').split('00').sort();
    assert.deepEqual(split(stdout), split(expected));
  });
}

test('malformed names do not match a literal replacement character', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  await writeFuseFile(fs, '/work/ÿ.txt', new Uint8Array());
  await writeFuseFile(fs, '/work/\uFFFD.txt', new Uint8Array());
  let stdout = '';
  const result = await createFdCommand().execute({command: 'fd', args: ['-I', '\uFFFD'], cwd: '/work', env: {}, fs: byteNames(fs),
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write() {}},
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, '\uFFFD.txt\n');
});

for (const showErrors of [false, true]) test(`traversal errors are ${showErrors ? 'reported' : 'silent'} and do not fail the search`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/denied', {recursive: true});
  await writeFuseFile(fs, '/work/keep', new Uint8Array());
  const observed = new Proxy(fs, {get(target, key) {
    if (key === 'readdirChild') return undefined;
    if (key === 'lookup') return async (...args: Parameters<typeof fs.lookup>) => {
      if (new TextDecoder().decode(args[1]) === 'denied') throw new FsError('EACCES', {path: '/work/denied'});
      return fs.lookup(...args);
    };
    return Reflect.get(target, key);
  }});
  let stdout = '', stderr = '';
  const result = await createFdCommand().execute({command: 'fd', args: ['-I', '-t', 'f', ...(showErrors ? ['--show-errors'] : [])], cwd: '/work', env: {}, fs: observed,
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, 'keep\n');
  if (showErrors) assert.match(stderr, /denied/);
  else assert.equal(stderr, '');
});

for (const mode of ['-x', '-X', '-l']) test(`raw filename identity reaches ${mode} invocation`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  await writeFuseFile(fs, '/work/ÿ.txt', new Uint8Array());
  let calls = 0;
  const invoke: NonNullable<CommandContext['invoke']> = async (_command, args, options) => {
    calls++;
    const carrier = getCommandArguments({args, argumentValues: options!.argumentValues!});
    assert.deepEqual(carrier.bytes(args.length - 1), raw('./\xff.txt'));
    return {exitCode: 0};
  };
  const result = await createFdCommand().execute({command: 'fd', args: ['-I', mode, ...(mode === '-l' ? [] : ['inspect', '{}'])], cwd: '/work', env: {}, fs: byteNames(fs), invoke,
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: {async write() {}}, stderr: {async write() {}},
  });
  assert.equal(result.exitCode, 0);
  assert.equal(calls, 1);
});

// The memory provider only admits UTF-8 names. Model a byte-capable Unix
// provider at the FUSE boundary while retaining its real handles and metadata.
function byteNames(fs: FuseFileSystem): FuseFileSystem {
  return new Proxy(fs, {get(target, key) {
    if (key === 'readdirChild' || key === 'statChild' || key === 'statChildren' || key === 'getpath') return undefined;
    if (key === 'lookup') return async (parent: Parameters<typeof fs.lookup>[0], name: Uint8Array, options: Parameters<typeof fs.lookup>[2]) =>
      fs.lookup(parent, name[0] === 255 || name[0] === 254 ? encoder.encode(String.fromCharCode(...name)) : name, options);
    if (key === 'readdir') return async (...args: Parameters<typeof fs.readdir>) => {
      const page = await fs.readdir(...args);
      return {...page, entries: page.entries.map(entry => {
        const name = new TextDecoder().decode(entry.name);
        return {...entry, name: name.startsWith('ÿ') || name.startsWith('þ') ? raw(name) : entry.name};
      })};
    };
    return Reflect.get(target, key);
  }});
}

for (const hyperlink of [false, true]) test(`raw filenames survive color and hyperlink output: ${hyperlink}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work');
  await writeFuseFile(fs, '/work/ÿ.txt', new Uint8Array());
  const stdout: number[] = [];
  const result = await createFdCommand().execute({command: 'fd', args: ['-I', '--color=always', ...(hyperlink ? ['--hyperlink=always'] : [])], cwd: '/work', env: {LS_COLORS:'*.txt=31'}, fs: byteNames(fs),
    signal: new AbortController().signal, stdin: (async function*(){})(),
    stdout: {async write(bytes) {stdout.push(...bytes);}}, stderr: {async write() {}},
  });
  assert.equal(result.exitCode, 0);
  const colored = '\x1b[31mÿ.txt\x1b[0m';
  assert.deepEqual(Uint8Array.from(stdout), raw(hyperlink ? '\x1b]8;;file:///work/%FF.txt\x1b\\' + colored + '\x1b]8;;\x1b\\\n' : colored + '\n'));
});
