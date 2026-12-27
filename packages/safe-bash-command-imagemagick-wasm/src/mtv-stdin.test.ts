import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createBytePipe, toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from './index.js';

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Recorded MTV dimension lines followed by RGB bytes, independently decoded
// with Netpbm 11.5.2. The gradient includes zero bytes and spans three rows.
const frames = [
  { name: 'single pixel', input: 'MSAxChFTyQ==', rgba: 'EVPJ/w==' },
  { name: '7x3 gradient', input: 'NyAzCg1hyzJsAFd3NXyCaqGNn8aY1OujCVR+3HmJEZ6URsOfe+iqsA215TLAGpub7cCmIuWxVwq8jC/HwVTS9nndKw==',
    rgba: 'DWHL/zJsAP9XdzX/fIJq/6GNn//GmNT/66MJ/1R+3P95iRH/npRG/8Ofe//oqrD/DbXl/zLAGv+bm+3/wKYi/+WxV/8KvIz/L8fB/1TS9v953Sv/' },
];
const sequence = [frames[0]!, frames[1]!, frames[0]!];
const cases = [
  ...frames.map(frame => ({ name: frame.name, input: Buffer.from(frame.input, 'base64'),
    expected: Buffer.from(frame.rgba, 'base64'), selection: '' })),
  ...[
    { selection: '', indices: [0, 1, 2] },
    { selection: '[0]', indices: [0] },
    { selection: '[1]', indices: [1] },
    { selection: '[2]', indices: [2] },
    { selection: '[1-2]', indices: [1, 2] },
    { selection: '[2,0]', indices: [2, 0] },
  ].map(({ selection, indices }) => ({
    name: `three frames ${selection || 'all'}`, selection,
    input: Buffer.concat(sequence.map(frame => Buffer.from(frame.input, 'base64'))),
    expected: Buffer.concat(indices.map(index => Buffer.from(sequence[index]!.rgba, 'base64'))),
  })),
];

for (const fixture of cases) for (const mode of ['filename', 'redirect', 'sdk', 'pipeline']) {
  test(`MTV ${fixture.name} exact pixels via ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const signal = AbortSignal.timeout(10000);
    const pipe = createBytePipe({ signal, highWaterMark: 8 });
    let stderr = '';
    try {
      await writeFuseFile(fs, '/input.mtv', fixture.input);
      await writeFuseFile(fs, '/out.rgba', Buffer.from('sentinel'));
      const decode = createMagickCommand().execute({
        command: 'magick',
        args: [`mtv:${mode === 'filename' ? '/input.mtv' : '-'}${fixture.selection}`, '-depth', '8', 'rgba:/out.rgba'],
        fs, cwd: '/', env: {}, signal,
        stdin: mode === 'pipeline' ? pipe.readable : toByteSource(mode === 'redirect'
          ? await readFuseFile(fs, '/input.mtv') : mode === 'sdk' ? fixture.input : ''),
        stdout: { async write() { assert.fail('unexpected stdout'); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      const [result] = await Promise.all([decode, (async () => {
        if (mode !== 'pipeline') return;
        try {
          // Split both the dimension lines and pixel samples across writes.
          for (let i = 0; i < fixture.input.length; i += 2) await pipe.writable.write(fixture.input.subarray(i, i + 2));
        } finally { await pipe.close(); }
      })()]);
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: '' });
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), fixture.expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.mtv')), fixture.input);
    } finally {
      await pipe.abort();
      await fs.destroy();
    }
  });
}

for (const input of [Buffer.from('1 1\n'), Buffer.from('1 1\n\x11\x53'), Buffer.from('999 999\n\x11\x53\xc9', 'binary')]) {
  for (const stream of [false, true]) {
    test(`MTV incomplete raster ${input.length} bytes via ${stream ? 'stdin' : 'filename'}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const sentinel = Buffer.from('existing output');
      let stderr = '';
      try {
        await writeFuseFile(fs, '/input.mtv', input);
        await writeFuseFile(fs, '/out.rgba', sentinel);
        const result = await createMagickCommand().execute({
          command: 'magick', args: [stream ? 'mtv:-' : 'mtv:/input.mtv', '-depth', '8', 'rgba:/out.rgba'],
          fs, cwd: '/', env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(stream ? input : ''),
          stdout: { async write() { assert.fail('unexpected stdout'); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.notEqual(result.exitCode, 0);
        assert.match(stderr, /insufficient image data|unable to read image data/i);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/input.mtv')), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out.rgba')), sentinel);
      } finally { await fs.destroy(); }
    });
  }
}
