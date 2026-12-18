import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { expect, it } from 'vitest';
import { run } from './test-support.js';

// Contract: ast-grep 0.45.3 utils/args.rs InputArgs and NoIgnore::walk,
// using ignore::WalkBuilder's ordered overrides and ignore-file precedence.
const project = {
  '/project/.git/HEAD': '',
  '/project/.gitignore': 'ignored/\n*.generated.ts\n',
  '/project/.ignore': 'dot.ts\n',
  '/project/.git/info/exclude': 'excluded.ts\n',
  '/project/visible.ts': 'x',
  '/project/.hidden.ts': 'x',
  '/project/.hidden/nested.ts': 'x',
  '/project/ignored/a.ts': 'x',
  '/project/a.generated.ts': 'x',
  '/project/dot.ts': 'x',
  '/project/excluded.ts': 'x'
};
const cwd = { cwd: '/project' };

it('skips hidden and ignored files and prunes their directories', async () => {
  expect(await run(['-p', 'x'], project, '', { maxFiles: 1 }, cwd))
    .toMatchObject({ exitCode: 0, stdout: 'visible.ts:1:x\n', stderr: '' });
});

it.each([
  ['hidden', '.hidden/nested.ts:1:x\n.hidden.ts:1:x\nvisible.ts:1:x\n'],
  ['dot', 'dot.ts:1:x\nvisible.ts:1:x\n'],
  ['exclude', 'excluded.ts:1:x\nvisible.ts:1:x\n'],
  ['vcs', 'a.generated.ts:1:x\nexcluded.ts:1:x\nignored/a.ts:1:x\nvisible.ts:1:x\n']
])('disables only the requested %s ignore category', async (category, stdout) => {
  expect(await run(['-p', 'x', '--no-ignore', category], project, '', {}, cwd))
    .toMatchObject({ exitCode: 0, stdout, stderr: '' });
});

it('combines repeated no-ignore options and validates their values', async () => {
  const files = { '/.ignore': 'a.ts\n', '/a.ts': 'x', '/.hidden.ts': 'x' };
  expect(await run(['-p', 'x', '--no-ignore=hidden', '--no-ignore', 'dot'], files))
    .toMatchObject({ exitCode: 0, stdout: '.hidden.ts:1:x\na.ts:1:x\n', stderr: '' });
  expect(await run(['-p', 'x', '--no-ignore', 'everything'], files))
    .toMatchObject({ exitCode: 2, stdout: '', stderr: 'ast-grep: invalid ignore category: everything\n' });
});

it('honors nested negation, source precedence, and case-sensitive ignore patterns', async () => {
  expect(await run(['-p', 'x'], {
    '/.git/HEAD': '', '/.gitignore': '*.ts\n', '/.ignore': '!keep.ts\n',
    '/sub/.gitignore': '!nested.ts\n', '/sub/nested.ts': 'x', '/sub/skip.ts': 'x',
    '/sub/keep.ts': 'x', '/UPPER.TS': 'x'
  })).toMatchObject({ exitCode: 0, stdout: 'sub/keep.ts:1:x\nsub/nested.ts:1:x\nUPPER.TS:1:x\n', stderr: '' });
});

it('requires a repository for VCS ignores and reads parents unless disabled', async () => {
  const files = { '/.gitignore': '*.ts\n', '/.ignore': 'skip.ts\n', '/sub/skip.ts': 'x', '/sub/keep.ts': 'x' };
  expect(await run(['-p', 'x', 'sub'], files)).toMatchObject({ exitCode: 0, stdout: 'sub/keep.ts:1:x\n' });
  expect(await run(['-p', 'x', '--no-ignore', 'parent', 'sub'], files))
    .toMatchObject({ exitCode: 0, stdout: 'sub/keep.ts:1:x\nsub/skip.ts:1:x\n', stderr: '' });
});

it('uses virtual global Git excludes and lets local rules override them', async () => {
  const files = {
    '/home/.gitconfig': '[core]\n excludesFile = ~/custom-ignore\n',
    '/home/custom-ignore': '*.ts\n', '/project/.git/HEAD': '',
    '/project/.gitignore': '!keep.ts\n', '/project/keep.ts': 'x', '/project/skip.ts': 'x'
  };
  const overrides = { ...cwd, env: { HOME: '/home' } };
  expect(await run(['-p', 'x'], files, '', {}, overrides))
    .toMatchObject({ exitCode: 0, stdout: 'keep.ts:1:x\n', stderr: '' });
  expect(await run(['-p', 'x', '--no-ignore', 'global'], files, '', {}, overrides))
    .toMatchObject({ exitCode: 0, stdout: 'keep.ts:1:x\nskip.ts:1:x\n', stderr: '' });
});

it('keeps explicit paths and positive globs searchable while preserving pruned parents', async () => {
  expect(await run(['-p', 'x', '.hidden.ts', 'ignored/a.ts'], project, '', {}, cwd))
    .toMatchObject({ exitCode: 0, stdout: '.hidden.ts:1:x\nignored/a.ts:1:x\n', stderr: '' });
  expect(await run(['-p', 'x', '--globs', '*.ts'], project, '', {}, cwd))
    .toMatchObject({ exitCode: 0, stdout: '.hidden.ts:1:x\na.generated.ts:1:x\ndot.ts:1:x\nexcluded.ts:1:x\nvisible.ts:1:x\n', stderr: '' });
});

it('applies the same traversal policy to scans and leaves excluded files unchanged', async () => {
  const result = await run(['scan', '--inline-rules', 'id: change\nlanguage: TypeScript\nrule: {pattern: x}\nfix: y', '-U'], project, '', {}, cwd);
  expect(result).toMatchObject({ exitCode: 0, stdout: '', stderr: 'Applied 1 changes\n' });
  for (const path of ['/project/visible.ts', '/project/.hidden.ts', '/project/ignored/a.ts']) {
    expect(new TextDecoder().decode(await readFuseFile(result.fs, path))).toBe(path.endsWith('/visible.ts') ? 'y' : 'x');
  }
});

it('charges ignore-file contents to the input budget', async () => {
  const result = await run(['-p', 'x'], { '/.ignore': 'skip.ts\n', '/keep.ts': 'x' }, '', { maxInputBytes: 2 });
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe('');
});

it('follows virtual file and directory symlinks only when requested', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/source');
    await mkdirFusePath(fs, '/project');
    await writeFuseFile(fs, '/source/a.ts', new TextEncoder().encode('x'));
    await symlinkFusePath(fs, '/source/a.ts', '/project/link.ts');
    await symlinkFusePath(fs, '/source', '/project/linked');
    expect(await run(['-p', 'x'], {}, '', {}, { ...cwd, fs }))
      .toMatchObject({ exitCode: 1, stdout: '', stderr: '' });
    expect(await run(['-p', 'x', '--follow'], {}, '', {}, { ...cwd, fs }))
      .toMatchObject({ exitCode: 0, stdout: 'link.ts:1:x\nlinked/a.ts:1:x\n', stderr: '' });
  } finally { await fs.destroy(); }
});

it.each(['loop', 'broken'])('reports %s symlinks with bounded traversal', async kind => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/project');
    await symlinkFusePath(fs, kind === 'loop' ? '/project' : '/missing', '/project/link');
    const result = await run(['-p', 'x', '--follow'], {}, '', { maxDirectoryEntries: 10 }, { ...cwd, fs });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(kind === 'loop' ? 'filesystem loop' : 'ENOENT');
    expect(result.stderr).not.toContain('limit');
  } finally { await fs.destroy(); }
});

it('prunes ignored descendants before charging file and directory limits', async () => {
  expect(await run(['-p', 'x'], {
    '/.ignore': 'skip/\n', '/skip/nested/large.ts': 'x'.repeat(100), '/keep.ts': 'x'
  }, '', { maxFiles: 1, maxDirectoryEntries: 4, maxInputBytes: 7 }))
    .toMatchObject({ exitCode: 0, stdout: 'keep.ts:1:x\n', stderr: '' });
});

it('uses default XDG Git excludes only in repositories', async () => {
  const files = { '/config/git/ignore': 'skip.ts\n', '/project/skip.ts': 'x' };
  const overrides = { ...cwd, env: { XDG_CONFIG_HOME: '/config' } };
  expect(await run(['-p', 'x'], files, '', {}, overrides))
    .toMatchObject({ exitCode: 0, stdout: 'skip.ts:1:x\n', stderr: '' });
  expect(await run(['-p', 'x'], { ...files, '/project/.git/HEAD': '' }, '', {}, overrides))
    .toMatchObject({ exitCode: 1, stdout: '', stderr: '' });
});

it('keeps repository detection when parent ignore files are disabled', async () => {
  expect(await run(['-p', 'x', '--no-ignore', 'parent', 'sub'], {
    '/.git/HEAD': '', '/.gitignore': 'keep.ts\n',
    '/sub/.gitignore': 'skip.ts\n', '/sub/skip.ts': 'x', '/sub/keep.ts': 'x'
  })).toMatchObject({ exitCode: 0, stdout: 'sub/keep.ts:1:x\n', stderr: '' });
});

it('resets VCS ignore rules at nested repository boundaries', async () => {
  expect(await run(['-p', 'x'], {
    '/.git/HEAD': '', '/.gitignore': '*.ts\n',
    '/sub/.git/HEAD': '', '/sub/a.ts': 'x', '/skip.ts': 'x'
  })).toMatchObject({ exitCode: 0, stdout: 'sub/a.ts:1:x\n', stderr: '' });
});
