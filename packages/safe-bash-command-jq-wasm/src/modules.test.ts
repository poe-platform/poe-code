import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { createJqCommand, preloadJqWasm } from './index.js';

before(() => preloadJqWasm(new URL('../dist/runtime/', import.meta.url)));

// Finite identity/addition chains, recorded against native jq 1.7. jq 1.8.2
// incorrectly drops their transitive dependencies before compiling the calls.
const cases = [
  {
    name: 'three namespaced modules',
    files: {
      'first.jq': 'import "second" as middle; def value: middle::value;',
      'second.jq': 'import "third" as leaf; def value: leaf::value;',
      'third.jq': 'def value: 42;',
    },
    filter: 'import "first" as app; app::value',
  },
  {
    name: 'distinct aliases and functions with addition',
    files: {
      'first.jq': 'import "second" as middle; def first: middle::second + 1;',
      'second.jq': 'import "third" as leaf; def second: leaf::third + 1;',
      'third.jq': 'import "fourth" as last; def third: last::fourth + 1;',
      'fourth.jq': 'def fourth: 39;',
    },
    filter: 'import "first" as app; app::first',
  },
  {
    name: 'three included modules',
    files: {
      'first.jq': 'include "second"; def first: second;',
      'second.jq': 'include "third"; def second: third;',
      'third.jq': 'def third: 42;',
    },
    filter: 'include "first"; first',
  },
  {
    name: 'shared dependency imported twice',
    files: {
      'first.jq': 'import "second" as a; import "third" as b; def value: a::value + b::value;',
      'second.jq': 'import "fourth" as c; def value: c::value;',
      'third.jq': 'import "fourth" as d; def value: d::value;',
      'fourth.jq': 'def value: 21;',
    },
    filter: 'import "first" as app; app::value',
  },
  {
    name: 'shallow import',
    files: { 'first.jq': 'def value: 42;' },
    filter: 'import "first" as app; app::value',
  },
  {
    name: 'inline definitions',
    files: {},
    filter: 'def third: 40; def second: third + 1; def first: second + 1; first',
  },
];

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, filter: string) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createJqCommand().execute({ command: 'jq', args: ['-L', 'lib', '-nc', filter], fs,
    cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

for (const { name, files, filter } of cases) {
  test(`jq preserves ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/lib');
      for (const [path, source] of Object.entries(files)) await writeFuseFile(fs, `/lib/${path}`, Buffer.from(source));
      assert.deepEqual(await run(fs, filter), { stdout: '42\n', stderr: '', exitCode: 0 });
      assert.deepEqual(await run(fs, '6*7'), { stdout: '42\n', stderr: '', exitCode: 0 });
      for (const [path, source] of Object.entries(files)) assert.equal(Buffer.from(await readFuseFile(fs, `/lib/${path}`)).toString(), source);
    } finally { await fs.destroy(); }
  });
}

for (const dependency of ['first', 'second']) {
  test(`jq still rejects ${dependency === 'first' ? 'self' : 'mutual'} circular imports and recovers`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/lib');
      await writeFuseFile(fs, '/lib/first.jq', Buffer.from(`import "${dependency}" as next; def value: next::value;`));
      await writeFuseFile(fs, '/lib/second.jq', Buffer.from('import "first" as next; def value: next::value;'));
      const result = await run(fs, 'import "first" as app; app::value');
      assert.equal(result.exitCode, 3);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /circular import of \/lib\/first.jq/);
      assert.doesNotMatch(result.stderr, /Aborted|Assertion failed/);
      assert.deepEqual(await run(fs, '6*7'), { stdout: '42\n', stderr: '', exitCode: 0 });
    } finally { await fs.destroy(); }
  });
}
