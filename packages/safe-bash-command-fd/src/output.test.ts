import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile, setattrFusePath, symlinkFusePath } from '@poe-code/safe-fs/runtime-core';
import { createFdCommand, evalSyncFd } from './index.js';

// fd v10.2.0 output.rs/cli.rs: separate parent/name/slash colors, OSC 8
// around the complete displayed entry, and optional values require '='.
async function run(args: string[], env: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/work/sub', { recursive: true });
  await setattrFusePath(fs, '/work/sub', { mode: 0o755 });
  await writeFuseFile(fs, '/work/sub/a #é.txt', new Uint8Array());
  await writeFuseFile(fs, '/work/run', new Uint8Array());
  await setattrFusePath(fs, '/work/run', { mode: 0o755 });
  await symlinkFusePath(fs, 'sub', '/work/link');
  let stdout = '', stderr = '';
  const calls: string[][] = [];
  const result = await createFdCommand().execute({
    command: 'fd', args: ['-I', ...args], cwd: '/work', env, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke(command, args) { calls.push([command, ...args]); return { exitCode: 0 }; },
  });
  return { ...result, stdout, stderr, calls };
}
const colors = { LS_COLORS: 'di=01;34:ln=36:ex=32:*.txt=35' };
for (const mode of ['auto', 'never']) test(`fd ${mode} color leaves byte streams plain`, async () => {
  assert.deepEqual(await run(['--color=' + mode], colors), {
    exitCode: 0, stdout: 'link\nrun\nsub/\nsub/a #é.txt\n', stderr: '', calls: [],
  });
});
test('fd forced color styles directories, links, executables, and file suffixes', async () => {
  assert.deepEqual(await run(['--color=always'], colors), {
    exitCode: 0, stdout: '\x1b[36mlink\x1b[0m\n\x1b[32mrun\x1b[0m\n\x1b[1;34msub\x1b[0m\x1b[1;34m/\x1b[0m\n\x1b[1;34msub/\x1b[0m\x1b[35ma #é.txt\x1b[0m\n', stderr: '', calls: [],
  });
});
test('fd forced color uses a default palette and overrides NO_COLOR', async () => {
  const result = await run(['--color=always', '-t', 'd'], { NO_COLOR: '1' });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '\x1b[38;5;81msub\x1b[0m\x1b[38;5;81m/\x1b[0m\n');
});
test('fd hyperlinks encode virtual absolute paths independently of displayed formatting', async () => {
  assert.deepEqual(await run(['--hyperlink=always', '-t', 'f', '-e', 'txt', '--path-separator=::', '--format=found: {}', '-0']), {
    exitCode: 0, stdout: '\x1b]8;;file:///work/sub/a%20%23%C3%A9.txt\x1b\\found: .::sub::a #é.txt\x1b]8;;\x1b\\\0', stderr: '', calls: [],
  });
});
for (const [flags, linked] of [
  [['--hyperlink'], false], [['--hyperlink=auto', '--color=always'], true],
  [['--hyper', '--color=always'], true], [['--hyperlink=never', '--color=always'], false],
] as const) test(`fd hyperlink mode ${flags.join(' ')}`, async () => {
  const result = await run([...flags, '-t', 'd', '--format={}']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, linked ? '\x1b]8;;file:///work/sub\x1b\\sub\x1b]8;;\x1b\\\n' : 'sub\n');
});
for (const [flag, plain, nul] of [
  ['--strip-cwd-prefix=never', './run\n', './run\0'],
  ['--strip-cwd-prefix=always', 'run\n', 'run\0'],
  ['--strip-cwd-prefix=auto', 'run\n', './run\0'],
  ['--strip-cwd-prefix', 'run\n', 'run\0'],
] as const) test(`fd prefix mode ${flag}`, async () => {
  for (const [flags, expected] of [[[], plain], [['-0'], nul]] as const) {
    assert.deepEqual(await run([flag, ...flags, 'run']), { exitCode: 0, stdout: expected, stderr: '', calls: [] });
  }
  const result = await run([flag, '--color=always', '--hyperlink=always', 'run', '-x', 'inspect']);
  assert.deepEqual(result, { exitCode: 0, stdout: '', stderr: '', calls: [['inspect', nul.slice(0, -1)]] });
});
test('fd decorations respect base directory and absolute display paths', async () => {
  const result = await run(['-C', 'sub', '-a', '--hyperlink=always']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, '\x1b]8;;file:///work/sub/a%20%23%C3%A9.txt\x1b\\/work/sub/a #é.txt\x1b]8;;\x1b\\\n');
});
for (const flag of ['--color=invalid', '--hyperlink=', '--hyperlink=invalid', '--strip-cwd-prefix=invalid']) test(`fd rejects ${flag} before execution`, async () => {
  const result = await run([flag, '-x', 'inspect']);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, '');
  assert.deepEqual(result.calls, []);
  assert.ok(result.stderr.includes('mode'));
});
test('fd synchronous searches defer decoration and honor prefix modes', () => {
  const inspect = (path: string) => path === '/work' ? { type: 'directory' as const, size: 0, children: [{ name: 'file', type: 'file' as const, size: 0 }] } : undefined;
  assert.equal(evalSyncFd(['-I', '--color=always'], '/work', inspect), undefined);
  assert.equal(evalSyncFd(['-I', '--hyperlink=always'], '/work', inspect), undefined);
  assert.equal(evalSyncFd(['-I', '--strip-cwd-prefix=never'], '/work', inspect), './file\n');
  assert.equal(evalSyncFd(['-I', '--strip-cwd-prefix=always', '-0'], '/work', inspect, true), 'file\0');
});

test('fd colors preserve custom separators and NUL framing', async () => {
  assert.deepEqual(await run(['-calways', '-0', '-t', 'd', '--path-separator=::'], colors), {
    exitCode: 0, stdout: '\x1b[1;34m.::\x1b[0m\x1b[1;34msub\x1b[0m\x1b[1;34m::\x1b[0m\0', stderr: '', calls: [],
  });
});
test('fd quiet searches never emit decorations', async () => {
  assert.deepEqual(await run(['-q', '--color=always', '--hyperlink=always']), {
    exitCode: 0, stdout: '', stderr: '', calls: [],
  });
});
test('fd suffix colors can be disabled and invalid styles cannot inject terminal commands', async () => {
  const result = await run(['--color=always', '-e', 'txt'], { LS_COLORS: 'di=0:*.txt=31:*.txt=0' });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'sub/a #é.txt\n');
  const invalid = await run(['--color=always', '-t', 'd'], { LS_COLORS: 'di=\x1b]0;title\x07' });
  assert.equal(invalid.exitCode, 0, invalid.stderr);
  assert.equal(invalid.stdout, 'sub/\n');
});
