import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/viff-gray-output.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Authored VIFF byte planes and double-valued gray maps in both endian orders.
// Expected RGBA includes black, gray 17 and white, plus RGB/RGBA, bitmap and
// explicit TrueColor controls. No reference decoder supplies these expectations.
for (const fixture of fixtures) for (const stream of [false, true]) {
  test(`VIFF preserves ${fixture.name} through ${stream ? 'binary stdout' : 'file'} writes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    const command = createMagickCommand();
    async function run(args: string[], stdin = Buffer.alloc(0)) {
      const stdout: Buffer[] = [];
      let stderr = '';
      const result = await command.execute({
        command: 'magick', args, fs, cwd: '/', env: {}, stdin: toByteSource(stdin),
        signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      return Buffer.concat(stdout);
    }
    try {
      await writeFuseFile(fs, '/in.viff', input);
      await run(['/in.viff', '-depth', '8', 'rgba:/before.raw']);
      assert.equal(Buffer.from(await readFuseFile(fs, '/before.raw')).toString('hex'), fixture.rgba);
      const stdout = await run(['/in.viff', ...(fixture.truecolor ? ['-type', 'TrueColor'] : []),
        stream ? 'viff:-' : '/out.viff']);
      const written = stream ? stdout : Buffer.from(await readFuseFile(fs, '/out.viff'));
      assert.equal(written[0], 0xab);
      assert.deepEqual(written.subarray(8, 520), input.subarray(8, 520), 'comment survives');
      if (!stream) assert.equal(stdout.length, 0);
      await run([stream ? 'viff:-' : '/out.viff', '-depth', '8', 'rgba:/after.raw'],
        stream ? written : undefined);
      assert.equal(Buffer.from(await readFuseFile(fs, '/after.raw')).toString('hex'), fixture.rgba);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.viff')), input);
    } finally { await fs.destroy(); }
  });
}
