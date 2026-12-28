import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unzipSync } from 'fflate';
import { createMemoryFuseFileSystem, createReadOnlyFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { bindFileOutputBudget } from 'safe-bash-contracts/filesystem-output-budget';
import { createPandocCommand, type PandocCommandsOptions } from '../dist/index.js';

const encoder = new TextEncoder(), decoder = new TextDecoder();
const document = '# First\n\nFirst paragraph.\n\n## Detail\n\nMore detail.\n\n# Second\n\nSecond paragraph.\n';
const command = createPandocCommand();

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], options?: PandocCommandsOptions,
  overrides: Partial<CommandContext> = {}) {
  let stderr = '', stdout = '';
  const result = await (options ? createPandocCommand(options) : command).execute({ command: 'pandoc', args, fs, cwd: '/work', env: {},
    stdin: toByteSource(''), stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
    stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }, signal: AbortSignal.timeout(10000), ...overrides });
  return { ...result, stderr, stdout };
}

for (const split of [1, 2]) for (const destination of ['site', 'nested/site', 'é site']) {
  test(`chunked HTML exports split level ${split} to ${destination}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/work');
      await mkdirFusePath(fs, '/work/nested');
      await writeFuseFile(fs, '/work/chapters.md', encoder.encode(document));
      await writeFuseFile(fs, '/work/nested/keep.txt', encoder.encode('untouched'));
      const args = ['chapters.md', '-t', 'chunkedhtml', `--split-level=${split}`, '--metadata', 'title=Report'];
      const zip = await run(fs, [...args, '-o', `${destination}.zip`]);
      assert.equal(zip.exitCode, 0, zip.stderr);
      const members = unzipSync(await readFuseFile(fs, `/work/${destination}.zip`));
      assert.deepEqual(Object.keys(members).sort(),
        [...['sitemap.json', 'index.html', '1-first.html', '2-second.html'], ...(split === 2 ? ['1.1-detail.html'] : [])].sort());
      const result = await run(fs, [...args, '-o', destination]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, '');
      for (const [name, bytes] of Object.entries(members)) {
        const actual = decoder.decode(await readFuseFile(fs, `/work/${destination}/${name}`));
        const expected = decoder.decode(bytes);
        if (name === 'sitemap.json') assert.deepEqual(JSON.parse(actual), JSON.parse(expected));
        else {
          assert.equal(actual, expected, name);
          for (const match of actual.matchAll(/href="([^"#]+\.html)(?:#[^"]*)?"/g)) {
            assert.ok(Object.hasOwn(members, match[1]!), `missing linked page ${match[1]}`);
          }
        }
      }
      const existing = await run(fs, [...args, '-o', destination]);
      assert.notEqual(existing.exitCode, 0);
      assert.match(existing.stderr, /Output directory .* already exists/);
      assert.equal(decoder.decode(await readFuseFile(fs, '/work/chapters.md')), document);
      assert.equal(decoder.decode(await readFuseFile(fs, '/work/nested/keep.txt')), 'untouched');
    } finally { await fs.destroy(); }
  });
}

test('directory export accepts long and attached options, defaults and custom chunk names', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/chapters.md', encoder.encode(document));
    await writeFuseFile(fs, '/work/defaults.yaml', encoder.encode('metadata:\n  title: Report\n'));
    for (const [index, options] of [
      ['--to=chunkedhtml', '--output=site'],
      ['-tchunkedhtml', '-osite'],
      ['--write', 'chunkedhtml', '--output', 'site'],
      ['-wchunkedhtml', '-o', 'site'],
    ].entries()) {
      const destination = `site${index}`;
      const args = options.map(value => value.replace('site', destination));
      const result = await run(fs, ['--defaults=defaults.yaml', ...args,
        '--chunk-template=chapter-%i.html', '--', 'chapters.md']);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.match(decoder.decode(await readFuseFile(fs, `/work/${destination}/chapter-first.html`)), /First paragraph/);
    }
    const info = await run(fs, ['-t', 'chunkedhtml', '-o', 'site', '--version']);
    assert.equal(info.exitCode, 0, info.stderr);
    assert.match(info.stdout, /^pandoc 3\.15/);
  } finally { await fs.destroy(); }
});

test('directory export respects file and entry limits and a read-only filesystem', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/chapters.md', encoder.encode(document));
    const args = ['chapters.md', '-t', 'chunkedhtml', '-o', 'site', '--metadata=title:Report'];
    for (const limits of [{ directoryEntries: 1 }, { fileBytes: 8000 }]) {
      const result = await run(fs, args, { limits });
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /limit exceeded/);
    }
    const result = await run(createReadOnlyFuseFileSystem(fs), args);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /EROFS|read-only/i);
    assert.equal(decoder.decode(await readFuseFile(fs, '/work/chapters.md')), document);
  } finally { await fs.destroy(); }
});

test('directory export preserves the output template variable and accepts a trailing slash', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/chapters.md', encoder.encode(document));
    await writeFuseFile(fs, '/work/template.html', encoder.encode('<aside>$outputfile$</aside>$body$'));
    const result = await run(fs, ['chapters.md', '-t', 'chunkedhtml', '-o', 'new/site/', '--template=template.html']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(decoder.decode(await readFuseFile(fs, '/work/new/site/index.html')), /<aside>new\/site\/<\/aside>/);
  } finally { await fs.destroy(); }
});

test('extraction charges caller file output and releases its memory on success and failure', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  const memoryBudget = { reserve(bytes: number) {
    reserved += bytes;
    return () => { reserved -= bytes; };
  } };
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/chapters.md', encoder.encode(document));
    const args = ['chapters.md', '-t', 'chunkedhtml', '--metadata=title:Report'];
    const registerCleanup: NonNullable<CommandContext['registerCleanup']> = () => {};
    bindFileOutputBudget({ registerCleanup }, sink => sink, async () => { throw new Error('caller file output limit'); });
    const failed = await run(fs, [...args, '-o', 'limited'], undefined, { memoryBudget, registerCleanup });
    assert.equal(failed.exitCode, 1);
    assert.match(failed.stderr, /caller file output limit/);
    assert.equal(reserved, 0);
    const result = await run(fs, [...args, '-o', 'site'], undefined, { memoryBudget });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});
