import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createIdentifyCommand, createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/mng-interpolation.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded RGBA PNGs in MNG containers. Constants must remain exact at every
// output pixel, including both endpoints. Ramp expectations are weighted endpoint
// averages with integral samples and unequal top/interior/bottom intervals 2/3/4.
// Method 2 varies alpha too; method 4 retains constant alpha. 16-bit samples are
// deliberately not 8-bit multiples. Controls cover both axes and methods 1–5.
for (const fixture of fixtures) test(`MNG interpolation: ${fixture.name}`, async () => {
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
        ...(route === 'coalesce' ? ['-coalesce'] : []), '-depth', String(fixture.depth), '-endian', 'MSB', 'rgba:/out.rgba'],
      route === 'stdin' ? input : undefined);
      const output = Buffer.from(await readFuseFile(fs, '/out.rgba'));
      const expected = fixture.pixel
        ? Buffer.from(fixture.pixel.repeat(fixture.width * fixture.height), 'hex')
        : Buffer.from(fixture.expected!, 'hex');
      assert.equal(output.length, expected.length, route);
      const mismatch = output.findIndex((value, index) => value !== expected[index]);
      assert.equal(mismatch, -1,
        `${route}: byte ${mismatch}: expected ${expected[mismatch]}, got ${output[mismatch]}`);
    }
    assert.equal((await run(createIdentifyCommand(), ['-format', '%w %h %n\n', '/in.mng'])).toString(),
      `${fixture.width} ${fixture.height} 1\n`);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.mng')), input);
  } finally { await fs.destroy(); }
});
