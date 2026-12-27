import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createBytePipe, toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/pdb-stdin.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded ImageViewer files and grayscale pixels checked with Netpbm 11.5.2.
// Padding to 400 bytes keeps the stream regression independent of compact-file
// size validation. Every input path receives the same encoded bytes.
for (const fixture of fixtures) for (const mode of ['filename', 'stdin', 'pipeline']) {
  test(`PDB ${fixture.name} exact pixels via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(fixture.source, 'base64');
    const expected = Buffer.from([...Buffer.from(fixture.gray, 'base64')].flatMap(value => [value, value, value, 255]));
    const signal = AbortSignal.timeout(10000);
    const pipe = createBytePipe({ signal, highWaterMark: 32 });
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.pdb', input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      const decode = createMagickCommand().execute({
        command: 'magick', args: [mode === 'filename' ? 'pdb:/input.pdb' : 'pdb:-', '-depth', '8', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, signal,
        stdin: mode === 'pipeline' ? pipe.readable : toByteSource(mode === 'stdin' ? await readFuseFile(fs, '/input.pdb') : ''),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      const [result] = await Promise.all([decode, (async () => {
        if (mode !== 'pipeline') return;
        try {
          for (let i = 0; i < input.length; i += 7) await pipe.writable.write(input.subarray(i, i + 7));
        } finally { await pipe.close(); }
      })()]);
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.pdb')), input);
    } finally {
      await pipe.abort();
      await fs.destroy();
    }
  });
}

for (const malformed of ['signature', 'truncated header', 'incomplete RLE']) for (const stream of [false, true]) {
  test(`PDB invalid ${malformed} via ${stream ? 'stdin' : 'filename'} preserves files`, async () => {
    const fs = createMemoryFuseFileSystem();
    let input = Buffer.from(fixtures[0]!.source, 'base64');
    if (malformed === 'signature') input.fill(0, 60, 68);
    else if (malformed === 'truncated header') input = input.subarray(0, 100);
    else {
      input = Buffer.from(fixtures[1]!.source, 'base64').subarray(0, 146);
      // A complete literal run supplies only one of the six required bytes.
      input[144] = 0;
      input[145] = 0xaa;
    }
    const sentinel = Buffer.from('existing output');
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.pdb', input);
      await writeFuseFile(fs, '/out.rgba', sentinel);
      const result = await createMagickCommand().execute({
        command: 'magick', args: [stream ? 'pdb:-' : 'pdb:/input.pdb', '-depth', '8', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(stream ? input : ''),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.notEqual(result.exitCode, 0);
      assert.match(stderr, malformed === 'incomplete RLE' ? /RLEDecoderError/ : /improper image header|insufficient image data/i);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.pdb')), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), sentinel);
    } finally { await fs.destroy(); }
  });
}
