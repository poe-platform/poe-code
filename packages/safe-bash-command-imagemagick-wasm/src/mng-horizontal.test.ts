import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createIdentifyCommand, createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mng-horizontal.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded MAGN fixtures: replication with uniform and unequal edge/interior
// factors, plus linear interpolation using exactly divisible channel differences.
// Replication inputs and expected pixels were independently checked with Pillow.
for (const fixture of fixtures) test(`MNG horizontal magnification: ${fixture.name}`, async () => {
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
    assert.equal((await run(createIdentifyCommand(), ['-format', '%w %h %n\n', '/in.mng'])).toString(),
      `${fixture.width} ${fixture.height} 1\n`);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mng')), input);
  } finally { await fs.destroy(); }
});
