import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { crc32 } from 'node:zlib';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandDefinition } from 'safe-bash-contracts';
import { createIdentifyCommand, createMagickCommand, preloadImageMagickWasm } from './index.js';
import fixtures from './fixtures/apng-read.json' with { type: 'json' };
import palette from './fixtures/apng-palette.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// Independently encoded 6x4 animations; expected composition also checked with Pillow.
for (const fixture of fixtures) test(`APNG reads ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixture.input, 'base64');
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
    await writeFuseFile(fs, '/in.png', input);
    assert.equal((await run(createIdentifyCommand(), ['-format', '%w %h %T\n', 'APNG:/in.png'])).toString(),
      '6 4 20\n6 4 40\n6 4 20\n');
    assert.equal((await run(createMagickCommand(), ['APNG:/in.png', '-coalesce', '-depth', '8', 'rgba:-'])).toString('hex'), fixture.rgba);
    for (const [selector, frames] of [['[1]', [1]], ['[1-2]', [1, 2]], ['[2,0]', [2, 0]]] as const) {
      assert.equal((await run(createMagickCommand(), [`APNG:/in.png${selector}`, '-coalesce', '-depth', '8', 'rgba:-'])).toString('hex'),
        frames.map(index => fixture.rgba.slice(index * 192, (index + 1) * 192)).join(''));
      assert.equal((await run(createIdentifyCommand(), ['-format', '%T\n', `APNG:/in.png${selector}`])).toString(),
        frames.map(index => `${[20, 40, 20][index]}\n`).join(''));
    }
    assert.equal((await run(createMagickCommand(), ['APNG:-', '-coalesce', '-depth', '8', 'rgba:-'], input)).toString('hex'), fixture.rgba);
    assert.equal((await run(createIdentifyCommand(), ['-format', '%w %h %T\n', 'APNG:-'], input)).toString(),
      '6 4 20\n6 4 40\n6 4 20\n');
    await run(createMagickCommand(), ['APNG:/in.png', '/out.gif']);
    assert.equal((await run(createMagickCommand(), ['/out.gif', '-coalesce', '-depth', '8', 'rgba:-'])).toString('hex'), fixture.rgba);
    assert.equal((await run(createIdentifyCommand(), ['-format', '%T\n', '/out.gif'])).toString(), '20\n40\n20\n');
    assert.equal((await run(createMagickCommand(), ['/in.png', '-depth', '8', 'rgba:-'])).toString('hex'), fixture.fallback);
    assert.equal((await run(createIdentifyCommand(), ['-format', '%n', '/in.png'])).toString(), '1');
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.png')), input);
  } finally { await fs.destroy(); }
});

test('APNG identifies and decodes one-bit palette transparency', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in.png', Buffer.from(palette.input, 'base64'));
    for (const command of [createIdentifyCommand(), createMagickCommand()]) {
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await command.execute({
        command: command.name, fs, cwd: '/', env: {}, stdin: toByteSource(''),
        args: command.name === 'identify' ? ['-format', '%w %h %T\n', 'APNG:/in.png'] :
          ['APNG:/in.png', '-coalesce', '-depth', '8', 'rgba:-'],
        signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const bytes = Buffer.concat(stdout);
      if (command.name === 'identify') assert.equal(bytes.toString(), '128 64 10\n128 64 100\n');
      else {
        assert.equal(bytes.length, 128 * 64 * 4 * 2);
        // FFmpeg independently confirms half-transparent blue OVER opaque black.
        for (const [index, pixel] of palette.pixels.entries()) {
          assert.equal(bytes.subarray(index * 32768, (index + 1) * 32768).toString('hex'),
            Buffer.from(pixel).toString('hex').repeat(8192));
        }
      }
    }
  } finally { await fs.destroy(); }
});

for (const damage of ['crc', 'sequence', 'bounds', 'count', 'truncated', 'missing-data', 'blend', 'dispose']) {
  test(`APNG rejects ${damage} and preserves conversion output`, async () => {
    const fs = createMemoryFuseFileSystem();
    let input = Buffer.from(fixtures[0]!.input, 'base64');
    if (damage === 'truncated') input = input.subarray(0, -12);
    else for (let offset = 8; offset < input.length; offset += input.readUInt32BE(offset) + 12) {
      const length = input.readUInt32BE(offset), type = input.toString('ascii', offset + 4, offset + 8);
      if (type === 'acTL' && damage === 'count') input.writeUInt32BE(4, offset + 8);
      else if (type === 'fcTL' && ['sequence', 'bounds', 'blend', 'dispose'].includes(damage)) {
        if (damage === 'sequence') input.writeUInt32BE(99, offset + 8);
        if (damage === 'bounds') input.writeUInt32BE(7, offset + 12);
        if (damage === 'blend') input[offset + 33] = 2;
        if (damage === 'dispose') input[offset + 32] = 3;
      } else if (type === 'IDAT' && damage === 'crc') input[offset + 8] = input[offset + 8]! ^ 1;
      else if (type === 'IDAT' && damage === 'missing-data') {
        input = Buffer.concat([input.subarray(0, offset), input.subarray(offset + length + 12)]);
        break;
      } else continue;
      if (damage !== 'crc') input.writeUInt32BE(crc32(input.subarray(offset + 4, offset + 8 + length)), offset + 8 + length);
      break;
    }
    try {
      await writeFuseFile(fs, '/in.png', input);
      await writeFuseFile(fs, '/out.raw', Buffer.from('sentinel'));
      for (const command of [createIdentifyCommand(), createMagickCommand()]) {
        let stderr = '';
        const result = await command.execute({
          command: command.name, fs, cwd: '/', env: {}, stdin: toByteSource(''),
          args: command.name === 'identify' ? ['APNG:/in.png'] : ['APNG:/in.png', 'rgba:/out.raw'],
          signal: AbortSignal.timeout(10000), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 1, stderr);
        assert.match(stderr, /corrupt image/i);
      }
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out.raw')), 'sentinel');
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in.png')), input);
    } finally { await fs.destroy(); }
  });
}
