import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, type FdCommandOptions } from './index.js';

// fd v10.2.0: cli.rs documents --ignore-file as low precedence;
// walk.rs adds global fd rules before explicit files and enables git_exclude.
async function search(files: Record<string, string>, args: string[] = [], env = {}, options: FdCommandOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/.git', { recursive: true });
  for (const [path, contents] of Object.entries(files)) {
    await mkdirFusePath(fs, path.slice(0, path.lastIndexOf('/')), { recursive: true });
    await writeFuseFile(fs, path, new TextEncoder().encode(contents));
  }
  let stdout = '', stderr = '';
  const result = await createFdCommand(options).execute({
    command: 'fd', args: ['-t', 'f', '-e', 'txt', ...args], cwd: '/work', env, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { exitCode: result.exitCode, stdout, stderr };
}

for (const name of ['.gitignore', '.ignore', '.fdignore']) {
  test(`${name} inclusions and exclusions override explicit ignore files`, async () => {
    assert.deepEqual(await search({
      '/work/keep.txt': '', '/work/skip.txt': '', '/work/other.txt': '',
      '/work/rules': '*.txt\n!skip.txt\n',
      ['/work/' + name]: '!keep.txt\nskip.txt\n',
    }, ['--ignore-file', 'rules']), { exitCode: 0, stdout: 'keep.txt\n', stderr: '' });
  });
}

test('repository excludes override custom rules and yield to gitignore', async () => {
  assert.deepEqual(await search({
    '/work/keep.txt': '', '/work/skip.txt': '', '/work/other.txt': '',
    '/work/rules': '*.txt\n!skip.txt\n',
    '/work/.git/info/exclude': '!keep.txt\nskip.txt\nother.txt\n',
    '/work/.gitignore': '!other.txt\n',
  }, ['--ignore-file', 'rules']), { exitCode: 0, stdout: 'keep.txt\nother.txt\n', stderr: '' });
});

for (const [flags, stdout] of [
  [[], 'nested/keep.txt\n'],
  [['--no-require-git'], 'nested/keep.txt\n'],
  [['--no-ignore-vcs'], 'keep.txt\nnested/keep.txt\nnested/skip.txt\n'],
  [['-I'], 'keep.txt\nnested/keep.txt\nnested/skip.txt\n'],
] as const) test(`repository excludes respect boundaries and flags: ${flags.join(' ')}`, async () => {
  assert.deepEqual(await search({
    '/work/keep.txt': '', '/work/nested/keep.txt': '', '/work/nested/skip.txt': '',
    '/work/.git/info/exclude': 'keep.txt\n',
    '/work/nested/.git/info/exclude': 'skip.txt\n',
  }, [...flags]), { exitCode: 0, stdout, stderr: '' });
});

test('repository excludes are inherited only when parent ignore discovery is enabled', async () => {
  const files = { '/work/sub/skip.txt': '', '/work/.git/info/exclude': 'skip.txt\n' };
  assert.deepEqual(await search(files, ['', 'sub']), { exitCode: 0, stdout: '', stderr: '' });
  assert.deepEqual(await search(files, ['--no-ignore-parent', '', 'sub']), { exitCode: 0, stdout: 'sub/skip.txt\n', stderr: '' });
});

for (const [env, path] of [
  [{ HOME: '/home/user' }, '/home/user/.config/fd/ignore'],
  [{ HOME: '/home/user', XDG_CONFIG_HOME: '/config' }, '/config/fd/ignore'],
  [{ HOME: '/home/user', XDG_CONFIG_HOME: '' }, '/home/user/.config/fd/ignore'],
] as const) test(`global fd ignore discovery: ${JSON.stringify(env)}`, async () => {
  const files = {
    '/work/keep.txt': '', '/work/skip.txt': '',
    [path]: '/skip.txt\n',
  };
  assert.deepEqual(await search(files, [], env), { exitCode: 0, stdout: 'keep.txt\n', stderr: '' });
  for (const flag of ['-I', '--no-global-ignore-file']) {
    assert.deepEqual(await search(files, [flag], env), { exitCode: 0, stdout: 'keep.txt\nskip.txt\n', stderr: '' });
  }
  assert.deepEqual(await search({ ...files, '/work/rules': '!skip.txt\n' }, ['--ignore-file', 'rules'], env),
    { exitCode: 0, stdout: 'keep.txt\nskip.txt\n', stderr: '' });
});

test('XDG location replaces the home fallback and local rules override global rules', async () => {
  assert.deepEqual(await search({
    '/work/keep.txt': '', '/work/other.txt': '', '/work/skip.txt': '',
    '/home/user/.config/fd/ignore': 'other.txt\n',
    '/config/fd/ignore': '*.txt\n',
    '/work/.fdignore': '!keep.txt\n!other.txt\n',
  }, [], { HOME: '/home/user', XDG_CONFIG_HOME: '/config' }),
  { exitCode: 0, stdout: 'keep.txt\nother.txt\n', stderr: '' });
  assert.deepEqual(await search({
    '/work/keep.txt': '', '/home/user/.config/fd/ignore': 'keep.txt\n',
  }, [], { HOME: '/home/user', XDG_CONFIG_HOME: '/missing' }),
  { exitCode: 0, stdout: 'keep.txt\n', stderr: '' });
});

for (const path of ['/work/.git/info/exclude', '/config/fd/ignore']) {
  test(`discovered ignore reads preserve byte limits: ${path}`, async () => {
    const result = await search({ '/work/skip.txt': '', [path]: 'skip.txt\n' }, [],
      { XDG_CONFIG_HOME: '/config' }, { maxIgnoreFileBytes: 1 });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, '');
    assert.notEqual(result.stderr, '');
  });
}
