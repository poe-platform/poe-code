import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, type FuseInode } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";
import { Glob } from "./glob.js";
import { RegexSession } from "safe-bash-regex-engine/execution/portable";

test('file discovery validates ignore patterns once but skips impossible matches', async (t) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/src', { recursive: true });
  await writeFuseFile(fs, '/repo/.ignore', new TextEncoder().encode('node_modules/\n/dist/\n*.log\n!keep.log\n'));
  for (const name of ['index.ts', 'skip.log', 'keep.log']) await writeFuseFile(fs, `/repo/src/${name}`, new Uint8Array());
  const run = t.mock.method(RegexSession.prototype, 'run');
  const values = createCommandArguments(['--files', 'src']);
  let stdout = '', stderr = '';
  const result = await createRgCommand().execute({
    command: 'rg', args: values.args, argumentValues: values, cwd: '/repo', env: {}, fs: fs,
    stdin: toByteSource(''), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, 'src/index.ts\nsrc/keep.log\n');
  const requests = run.mock.calls.map(call => call.arguments);
  assert.ok(requests.some(([descriptor, rows]) => descriptor.kind === 'glob' && rows.length === 0 && descriptor.patterns.includes('node_modules/')));
  assert.ok(requests.every(([descriptor, rows]) => descriptor.kind !== 'glob' || rows.length === 0 || !descriptor.patterns.includes('node_modules/')),
    'unrelated ignore patterns must not be compiled and matched for each entry');
});

for (const sorted of [false, true]) {
  for (const depth of [0, 1, 2]) {
    test(`rg depth ${depth} is independent of insertion order (sorted=${sorted})`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, '/b_sub');
      const needle = new TextEncoder().encode('needle\n');
      if (!sorted) await writeFuseFile(fs, '/b_sub/mid.txt', needle);
      await mkdirFusePath(fs, '/b_sub/deep');
      await writeFuseFile(fs, '/b_sub/deep/bot.txt', needle);
      if (sorted) await writeFuseFile(fs, '/b_sub/mid.txt', needle);
      const values = createCommandArguments(['--max-depth', String(depth), 'needle', '/b_sub']);
      let stdout = '', stderr = '';
      const context = {
        command: 'rg', args: values.args, argumentValues: values, cwd: '/', env: {}, fs: fs,
        _fastMemoryBackingFs: fs, _hasInfiniteFsOpsLimit: true,
        stdin: toByteSource(''), signal: new AbortController().signal,
        stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      };
      const result = await createRgCommand().execute(context);
      assert.equal(stderr, '');
      assert.equal(result.exitCode, depth === 0 ? 1 : 0);
      assert.equal(stdout, depth === 0 ? '' : depth === 1 ? '/b_sub/mid.txt:needle\n' : '/b_sub/deep/bot.txt:needle\n/b_sub/mid.txt:needle\n');
    });
  }
}

test('rg reads ignore rules and emits JSON paths without Buffer', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/d');
  for (const [name, content] of [['.ignore', 'ignored.txt\n'], ['ignored.txt', 'needle\n'], ['🚀.txt', 'needle\n'], ['ﬀ.txt', 'needle\n']]) {
    await writeFuseFile(fs, `/d/${name}`, new TextEncoder().encode(content));
  }
  const values = createCommandArguments(['--json', 'needle', '/d']);
  let stdout = '', stderr = '';
  const context = {
    command: 'rg', args: values.args, argumentValues: values, cwd: '/', env: {}, fs: fs,
    _fastMemoryBackingFs: fs, _hasInfiniteFsOpsLimit: true,
    stdin: toByteSource(''), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Buffer')!;
  try {
    Object.defineProperty(globalThis, 'Buffer', { configurable: true, get() { throw new Error('Buffer is unavailable'); } });
    assert.equal((await createRgCommand().execute(context)).exitCode, 0);
  } finally {
    Object.defineProperty(globalThis, 'Buffer', original);
  }
  assert.equal(stderr, '');
  const events = stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.filter(event => event.type === 'begin').map(event => event.data.path.text), ['/d/ﬀ.txt', '/d/🚀.txt']);
  assert.equal(events.filter(event => event.type === 'match').length, 2);
});

test('recursive source scans use directory entries to avoid probing absent ignore files', async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, '/repo/.git', { recursive: true });
  await mkdirFusePath(memory, '/repo/packages/src', { recursive: true });
  await mkdirFusePath(memory, '/repo/packages/target', { recursive: true });
  await writeFuseFile(memory, '/repo/.gitignore', new TextEncoder().encode('target/\n'));
  await writeFuseFile(memory, '/repo/packages/src/.ignore', new TextEncoder().encode('skip/\n'));
  await mkdirFusePath(memory, '/repo/packages/src/skip');
  await writeFuseFile(memory, '/repo/packages/src/skip/ignored.rs', new TextEncoder().encode('throw_syntax_error\n'));
  await writeFuseFile(memory, '/repo/packages/src/lib.rs', new TextEncoder().encode('fn main() {}\n'));
  await writeFuseFile(memory, '/repo/packages/src/unicode_categories.rs', new TextEncoder().encode('throw_syntax_error\n'));
  await writeFuseFile(memory, '/repo/packages/target/generated.rs', new TextEncoder().encode('throw_syntax_error\n'));
  const reads: string[] = [];
  const listings: string[] = [];
  const core = memory;
  const paths = new Map<FuseInode, string>([[core.root, ""]]);
  const fs = { ...core,
    async lookup(...args: Parameters<typeof core.lookup>) {
      const entry = await core.lookup(...args);
      paths.set(entry.ino, `${paths.get(args[0])}/${new TextDecoder().decode(args[1])}`);
      return entry;
    },
    async open(...args: Parameters<typeof core.open>) { reads.push(paths.get(args[0])!); return core.open(...args); },
    async openSnapshot(...args: Parameters<NonNullable<typeof core.openSnapshot>>) { reads.push(paths.get(args[0])!); return core.openSnapshot!(...args); },
    async opendir(...args: Parameters<typeof core.opendir>) { listings.push(paths.get(args[0])!); return core.opendir(...args); },
  };
  const values = createCommandArguments(['-n', 'throw_syntax_error', 'packages', '-g', '*.rs', '-g', '!unicode_categories.rs']);
  let stdout = '', stderr = '';
  const result = await createRgCommand().execute({
    command: 'rg', args: values.args, argumentValues: values, cwd: '/repo', env: {}, fs,
    stdin: toByteSource(''), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1, stderr);
  assert.equal(stdout, '');
  assert.equal(stderr, '');
  assert.deepEqual(listings, ['/repo/packages', '/repo/packages/src']);
  assert.deepEqual(reads.filter(path => path.startsWith('/repo/packages/')), ['/repo/packages/src/.ignore', '/repo/packages/src/lib.rs'],
    'absent ignore files must not trigger backend reads for each visited directory');
});


test('directory discovery drops ignore rules that cannot match its subtree', async (t) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/src/deep', { recursive: true });
  await writeFuseFile(fs, '/repo/.ignore', new TextEncoder().encode('/docs/**/*.log\n/src/**/*.tmp\n'));
  await writeFuseFile(fs, '/repo/src/deep/keep.ts', new Uint8Array());
  await writeFuseFile(fs, '/repo/src/deep/café.ts', new Uint8Array());
  await writeFuseFile(fs, '/repo/src/deep/skip.tmp', new Uint8Array());
  const match = t.mock.method(Glob.prototype, 'mayMatch');
  const values = createCommandArguments(['--files', 'src']);
  let stdout = '', stderr = '';
  const result = await createRgCommand().execute({
    command: 'rg', args: values.args, argumentValues: values, cwd: '/repo', env: {}, fs: fs,
    stdin: toByteSource(''), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, 'src/deep/café.ts\nsrc/deep/keep.ts\n');
  const unrelated = match.mock.calls.filter(call => (call.this as Glob).source === '/docs/**/*.log');
  assert.deepEqual(unrelated.map(call => call.arguments[0]), ['src/deep/café.ts'],
    'only non-ASCII paths need the original rule set for engine validation');
});
