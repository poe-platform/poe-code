import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createBytePipe, toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/pict-stdin.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded Netpbm indexed pixels and an independently authored direct RGB
// pattern. Expected RGBA bytes do not come from ImageMagick's decoder.
for (const fixture of fixtures) {
  for (const header of ['zero', 'nonzero', 'ole']) {
    for (const format of ['pict', 'pct']) {
      for (const stream of [false, true]) {
        test(`${fixture.name} ${header} ${format} via ${stream ? 'stdin' : 'filename'}`, async () => {
          const fs = createMemoryFuseFileSystem();
          let input = Buffer.from(fixture.source, 'base64');
          if (header === 'nonzero') input.writeUInt16BE(0x1234);
          if (header === 'ole') input = Buffer.concat([Buffer.from('PICT'), input.subarray(512)]);
          try {
            await writeFuseFile(fs, `/in.${format}`, input);
            let stderr = '';
            const result = await createMagickCommand().execute({
              command: 'magick', args: [stream ? `${format}:-` : `/in.${format}`, '-depth', '8', 'rgba:/out.raw'],
              fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
              stdin: (async function* () {
                if (stream) for (let i = 0; i < input.length; i += 73) yield input.subarray(i, i + 73);
              })(),
              stdout: { async write() { assert.fail('unexpected stdout'); } },
              stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            });
            assert.equal(result.exitCode, 0, stderr);
            assert.equal(stderr, '');
            assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.expected);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, `/in.${format}`)), input);
          } finally { await fs.destroy(); }
        });
      }
    }
  }

  for (const format of ['pict', 'pct']) {
    test(`${fixture.name} binary ${format} pipeline preserves pixels`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from(fixture.source, 'base64');
      const signal = AbortSignal.timeout(10000);
      const pipe = createBytePipe({ signal, highWaterMark: 128 });
      let stderr = '';
      const context = { command: 'magick', fs, cwd: '/', env: {}, signal,
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      try {
        await writeFuseFile(fs, '/in.pict', input);
        const results = await Promise.all([
          Promise.resolve(createMagickCommand().execute({ ...context,
            args: ['/in.pict', `${format}:-`], stdin: toByteSource(''), stdout: pipe.writable,
          })).finally(() => pipe.close()),
          createMagickCommand().execute({ ...context,
            args: [`${format}:-`, '-depth', '8', 'rgba:/out.raw'], stdin: pipe.readable,
            stdout: { async write() { assert.fail('unexpected stdout'); } },
          }),
        ]);
        assert.deepEqual(results.map(result => result.exitCode), [0, 0], stderr);
        assert.equal(stderr, '');
        assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), fixture.expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pict')), input);
      } finally {
        await pipe.abort();
        await fs.destroy();
      }
    });
  }
}
