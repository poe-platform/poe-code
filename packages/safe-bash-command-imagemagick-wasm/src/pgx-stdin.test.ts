import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createBytePipe, toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/pgx-stdin.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded unsigned 8/16-bit PGX files checked with OpenJPEG 2.5.0.
// Widths 1, 3 and 4 span three rows, including zero and maximum samples.
for (const fixture of fixtures) for (const mode of ['filename', 'sdk', 'pipeline']) {
  test(`PGX ${fixture.id} exact pixels via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.input, 'base64');
    const signal = AbortSignal.timeout(8000);
    const pipe = createBytePipe({ signal, highWaterMark: 8 });
    let stderr = '';
    try {
      await writeFuseFile(fs, '/in.pgx', input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      const decode = createMagickCommand().execute({
        command: 'magick',
        args: [mode === 'filename' ? 'pgx:/in.pgx' : 'pgx:-', '-depth', '16', '-endian', 'MSB', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, signal,
        stdin: mode === 'pipeline' ? pipe.readable : toByteSource(mode === 'sdk' ? input : ''),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      const [result] = await Promise.all([decode, (async () => {
        if (mode !== 'pipeline') return;
        try {
          // Split headers and 16-bit samples across individual writes.
          for (let i = 0; i < input.length; i++) await pipe.writable.write(input.subarray(i, i + 1));
        } finally { await pipe.close(); }
      })()]);
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), Buffer.from(fixture.rgba16, 'base64'));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pgx')), input);
    } finally {
      await pipe.abort();
      await fs.destroy();
    }
  });
}

for (const fixture of [fixtures[0]!, fixtures[6]!]) for (const missing of [1, 3]) {
  for (const stream of [false, true]) {
    test(`PGX ${fixture.id} missing ${missing} bytes via ${stream ? 'stdin' : 'filename'}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const input = Buffer.from(fixture.input, 'base64').subarray(0, -missing);
      const sentinel = Buffer.from('existing output');
      let stderr = '';
      try {
        await writeFuseFile(fs, '/in.pgx', input);
        await writeFuseFile(fs, '/out.rgba', sentinel);
        const result = await createMagickCommand().execute({
          command: 'magick',
          args: [stream ? 'pgx:-' : 'pgx:/in.pgx', '-depth', '16', '-endian', 'MSB', 'rgba:/out.rgba'],
          fs, cwd: '/', env: {}, signal: AbortSignal.timeout(8000), stdin: toByteSource(stream ? input : ''),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.notEqual(result.exitCode, 0);
        assert.match(stderr, /unexpected end-of-file|insufficient image data/i);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.pgx')), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), sentinel);
      } finally { await fs.destroy(); }
    });
  }
}
