import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mng-palette-alpha.json' with { type: 'json' };
import validation from './fixtures/mng-palette-validation.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded 1/2/4/8-bit MNGs: imported palettes inherit global alpha, unless
// local tRNS overrides it. Local palettes inherit neither. Exact RGBA was
// independently checked by expanding palettes into PNGs and using Pillow.
for (const fixture of fixtures) test(`MNG palette alpha: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixture.source, 'base64');
  async function run(command: CommandDefinition, args: string[], stdin = new Uint8Array()) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await command.execute({
      command: command.name, args, fs, cwd: '/', env: {}, stdin: toByteSource(stdin),
      signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    return Buffer.concat(stdout);
  }
  try {
    await writeFuseFile(fs, '/in.mng', input);
    for (const route of ['file', 'stdin', 'coalesce']) {
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      await run(createMagickCommand(), [route === 'stdin' ? 'mng:-' : '/in.mng',
        ...(route === 'coalesce' ? ['-coalesce'] : []), '-depth', '8', 'rgba:/out.rgba'],
      route === 'stdin' ? input : undefined);
      assert.equal(Buffer.from(await readFuseFile(fs, '/out.rgba')).toString('hex'), fixture.expected, route);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mng')), input);
  } finally { await fs.destroy(); }
});

for (const fixture of validation) test(`palette validation: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const stderr: Uint8Array[] = [], stdout: Uint8Array[] = [];
  const input = Buffer.from(fixture.source, 'base64');
  const imported = fixture.name === 'oversized-import-alpha';
  try {
    const result = await createMagickCommand().execute({
      command: 'magick', args: [imported ? 'mng:-' : 'png:-', '-depth', '8', 'rgba:-'],
      fs, cwd: '/', env: {}, stdin: toByteSource(input), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    const diagnostic = Buffer.concat(stderr).toString();
    if (imported || fixture.name === 'empty-palette') {
      assert.notEqual(result.exitCode, 0);
      assert.match(diagnostic, imported ? /tRNS has more entries than global PLTE/ : /Invalid palette/);
    } else {
      assert.equal(result.exitCode, 0, diagnostic);
      const opaque = fixture.name === 'oversized-alpha' || fixture.name === 'misplaced-alpha';
      assert.equal(Buffer.concat(stdout).toString('hex'),
        (opaque ? 'ffff00ff00ffffff' : 'ffff00ff00ffff00').repeat(3));
      if (fixture.name === 'valid-local-alpha') assert.equal(diagnostic, '');
      else assert.match(diagnostic, /tRNS: (invalid|out of place|duplicate)/);
    }
  } finally { await fs.destroy(); }
});
