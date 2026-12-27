import { mkdirFusePath, readFuseFile, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createPlaywrightCli, type PlaywrightCliOptions } from './index.js';

async function fixture(options: PlaywrightCliOptions = {}) {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, '/work');
  const fs = memory, commands = new CommandRegistry(), cli = createPlaywrightCli(options);
  await cli.plugin.setup({ commands, use() {}, registerFileSystem() {} });
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = { command: 'playwright-cli', args: [], cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } };
  return { memory, fs, cli, stdout, stderr, run: (args: string[]) => commands.get('playwright-cli')!.execute({ ...context, args }) };
}

test('Playwright plugin reads and writes artifacts through native handles relative to cwd', async () => {
  const run = await fixture({ abilities: { screenshot: { async execute(request) {
    const input = await request.readFile('input');
    await request.writeArtifact(input, 'nested/output');
    await request.writeArtifact(Uint8Array.of(7));
  } } } });
  await writeFuseFile(run.memory, '/work/input', Uint8Array.of(1, 2, 3));
  try {
    assert.equal((await run.run(['screenshot'])).exitCode, 0, Buffer.concat(run.stdout).toString());
    assert.deepEqual(await readFuseFile(run.memory, '/work/nested/output'), Uint8Array.of(1, 2, 3));
    assert.deepEqual(Buffer.concat(run.stdout), Buffer.from([7]));
    assert.deepEqual(run.stderr, []);
  } finally { await run.cli.dispose(); }
});

test('Playwright workspace installation creates directories and preserves existing gitignore content', async () => {
  const run = await fixture();
  await mkdirFusePath(run.memory, '/work/.git');
  await writeFuseFile(run.memory, '/work/.gitignore', new TextEncoder().encode('existing'));
  try {
    assert.equal((await run.run(['install'])).exitCode, 0, Buffer.concat(run.stdout).toString());
    assert.equal((await statFusePath(run.memory, '/work/.playwright')).type, 'directory');
    assert.equal(new TextDecoder().decode(await readFuseFile(run.memory, '/work/.gitignore')),
      'existing\n# Playwright CLI output (may contain credentials)\n.playwright-cli/\n');
    assert.equal((await run.run(['install'])).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(run.memory, '/work/.gitignore')).split('.playwright-cli/').length, 2);
  } finally { await run.cli.dispose(); }
});

test('Playwright native artifact byte limit bounds reads of an oversized source', async () => {
  const run = await fixture({ limits: { maxArtifactBytes: 3 }, abilities: { screenshot: { async execute(request) {
    await request.readFile('input');
  } } } });
  await writeFuseFile(run.memory, '/work/input', Uint8Array.of(1, 2, 3, 4));
  const requests: number[] = [];
  const read = run.fs.read.bind(run.fs);
  run.fs.read = async (...args) => { requests.push(args[3]); return read(...args); };
  try {
    assert.equal((await run.run(['screenshot'])).exitCode, 1);
    assert.ok(requests.every(size => size <= 4));
  } finally { await run.cli.dispose(); }
});

async function retentionFixture(artifact?: string) {
  const run = await fixture({ adapter: { browsers: {}, async acquire() { throw new Error('unexpected browser acquisition'); } },
    abilities: { 'tab-list': true, screenshot: { scope: 'session', async execute(request) {
      if (artifact) await request.writeArtifact(Uint8Array.of(3, 4), artifact);
    } } } });
  const context = Object.assign(new EventEmitter(), { pages: () => [], async newPage() { throw new Error('unexpected page'); }, async close() {} });
  await run.cli.restoreSession({ name: 'owned', configuration: { outputDir: 'output', outputMaxSize: 1 },
    async acquire() { return { lease: { context, async release() {}, onClosed: () => () => {} } }; } });
  await mkdirFusePath(run.memory, '/work/output');
  await mkdirFusePath(run.memory, '/work/output/nested');
  await writeFuseFile(run.memory, '/work/output/nested/old', Uint8Array.of(1, 2));
  return run;
}

test('Playwright native retention removes oversized old artifacts inside the output tree', async () => {
  const run = await retentionFixture();
  try {
    assert.equal((await run.run(['-s=owned', 'screenshot'])).exitCode, 0, Buffer.concat(run.stdout).toString());
    await assert.rejects(statFusePath(run.memory, '/work/output/nested/old'), { code: 'ENOENT' });
  } finally { await run.cli.dispose(); }
});

for (const [name, paths] of [
  ['leading U+FEFF filename', ['\ufeffold.md']],
  ['leading U+FEFF directory', ['\ufeffarchive/old.md']],
  ['leading U+FEFF nested components', ['\ufeffarchive/\ufeffold.md']],
  ['distinct prefixed and unprefixed files', ['\ufeffold.md', 'old.md']],
  ['distinct prefixed and unprefixed directories', ['\ufeffarchive/old.md', 'archive/old.md']],
  ['ASCII filename', ['old.md']],
  ['Unicode filename', ['日本語.md']],
  ['nonleading U+FEFF filename', ['old\ufeff.md']],
] as const) test(`Playwright native retention preserves ${name} during eviction`, async () => {
  const run = await retentionFixture();
  try {
    for (const path of paths) {
      const filename = `/work/output/${path}`;
      await mkdirFusePath(run.memory, filename.slice(0, filename.lastIndexOf('/')), { recursive: true });
      await writeFuseFile(run.memory, filename, Uint8Array.of(1, 2));
    }
    assert.equal((await run.run(['-s=owned', 'tab-list'])).exitCode, 0, Buffer.concat(run.stdout).toString());
    for (const path of paths) await assert.rejects(statFusePath(run.memory, `/work/output/${path}`), { code: 'ENOENT' });
  } finally { await run.cli.dispose(); }
});

test('Playwright retention protects a leading U+FEFF artifact until the next invocation', async () => {
  const run = await retentionFixture('output/\ufeffshot.png');
  try {
    assert.equal((await run.run(['-s=owned', 'screenshot'])).exitCode, 0, Buffer.concat(run.stdout).toString());
    assert.deepEqual(await readFuseFile(run.memory, '/work/output/\ufeffshot.png'), Uint8Array.of(3, 4));
    assert.equal((await run.run(['-s=owned', 'tab-list'])).exitCode, 0, Buffer.concat(run.stdout).toString());
    await assert.rejects(statFusePath(run.memory, '/work/output/\ufeffshot.png'), { code: 'ENOENT' });
  } finally { await run.cli.dispose(); }
});

test('Playwright retention refuses files whose modification time is unavailable', async () => {
  const run = await retentionFixture();
  const lookup = run.fs.lookup.bind(run.fs);
  run.fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    if (entry.attr.type !== 'file') return entry;
    const attr = { ...entry.attr };
    delete attr.mtimeNs;
    return { ...entry, attr };
  };
  try {
    assert.equal((await run.run(['-s=owned', 'screenshot'])).exitCode, 1);
    assert.match(Buffer.concat(run.stdout).toString(), /ENOTSUP/);
    assert.deepEqual(await readFuseFile(run.memory, '/work/output/nested/old'), Uint8Array.of(1, 2));
  } finally { await run.cli.dispose(); }
});

test('Playwright retention refuses an output ancestor exchanged for an outside symlink', async () => {
  const run = await retentionFixture();
  await mkdirFusePath(run.memory, '/outside');
  await writeFuseFile(run.memory, '/outside/old', Uint8Array.of(8, 9));
  const lookup = run.fs.lookup.bind(run.fs);
  let swapped = false;
  run.fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    if (!swapped && new TextDecoder().decode(args[1]) === 'old') {
      swapped = true;
      await renameFusePath(run.memory, '/work/output/nested', '/work/moved');
      await symlinkFusePath(run.memory, '/outside', '/work/output/nested');
    }
    return entry;
  };
  try {
    await run.run(['-s=owned', 'screenshot']);
    assert.ok(swapped);
    assert.deepEqual(await readFuseFile(run.memory, '/outside/old'), Uint8Array.of(8, 9));
  } finally { await run.cli.dispose(); }
});

for (const changed of ['directory', 'file'] as const) test(`Playwright retention refuses a replaced ${changed} binding`, async () => {
  const run = await retentionFixture();
  await mkdirFusePath(run.memory, '/outside');
  await writeFuseFile(run.memory, '/outside/old', Uint8Array.of(8, 9));
  let swapped = false;
  if (changed === 'directory') {
    const readdir = run.fs.readdir.bind(run.fs);
    run.fs.readdir = async (...args) => {
      const page = await readdir(...args);
      if (!swapped && page.entries.some(entry => new TextDecoder().decode(entry.name) === 'nested')) {
        swapped = true;
        await renameFusePath(run.memory, '/work/output/nested', '/work/moved');
        await symlinkFusePath(run.memory, '/outside', '/work/output/nested');
      }
      return page;
    };
  } else {
    const lookup = run.fs.lookup.bind(run.fs);
    run.fs.lookup = async (...args) => {
      const entry = await lookup(...args);
      if (!swapped && new TextDecoder().decode(args[1]) === 'old') {
        swapped = true;
        await renameFusePath(run.memory, '/work/output/nested/old', '/work/moved');
        await writeFuseFile(run.memory, '/work/output/nested/old', Uint8Array.of(7, 7));
      }
      return entry;
    };
  }
  try {
    await run.run(['-s=owned', 'screenshot']);
    assert.ok(swapped);
    assert.deepEqual(await readFuseFile(run.memory, '/outside/old'), Uint8Array.of(8, 9));
    if (changed === 'file') assert.deepEqual(await readFuseFile(run.memory, '/work/output/nested/old'), Uint8Array.of(7, 7));
  } finally { await run.cli.dispose(); }
});
