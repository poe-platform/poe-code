import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createCompositeCommand, createMagickCommand, preloadImageMagickWasm } from './index.js';
import reference from './fixtures/displace-percent.json' with { type: 'json' };

before(() => preloadImageMagickWasm(new URL('../dist/runtime/', import.meta.url)));

// ImageMagick 7.1.2-35 Q16-HDRI, default edge sampling, RGBA8/16 in MSB order.
// Percentage scales use (map dimension - 1) / 200. An omitted Y scale copies
// the already-scaled X: 25% on this 4x3 map equals 0.375x0.375, or 25x37.5%.
for (const { name, args, hex } of reference.cases) {
  test(`composite ${name} preserves recorded displacement and alpha`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [path, input] of Object.entries(reference.inputs)) {
        await writeFuseFile(fs, path, Buffer.from(input, 'hex'));
      }
      const commands = [{ command: createCompositeCommand(), args }];
      if (args[1] === '25%') {
        for (const geometry of ['0.375x0.375', '25x37.5%']) {
          commands.push({ command: createCompositeCommand(), args: ['-displace', geometry, ...args.slice(2)] });
        }
        commands.push({ command: createMagickCommand(), args: [args[3]!, args[2]!,
          '-define', 'compose:args=25%', '-compose', 'Displace', '-composite', ...args.slice(4)] });
        commands.push({ command: createMagickCommand(), args: ['composite', ...args] });
      }
      for (const { command, args } of commands) {
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await command.execute({ command: command.name, args,
          fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
        assert.equal(Buffer.concat(stderr).toString(), '');
        assert.equal(Buffer.concat(stdout).toString(), '');
        assert.equal(Buffer.from(await readFuseFile(fs, '/out.raw')).toString('hex'), hex, args.join(' '));
      }
      for (const [path, input] of Object.entries(reference.inputs)) {
        assert.equal(Buffer.from(await readFuseFile(fs, path)).toString('hex'), input);
      }
    } finally { await fs.destroy(); }
  });
}

test('composite places the first image over the second image canvas', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    const result = await createCompositeCommand().execute({ command: 'composite',
      args: ['-size', '1x1', 'xc:red', '-size', '2x1', 'xc:blue', '-depth', '8', 'rgba:-'],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(5000),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), '');
    assert.equal(Buffer.concat(stdout).toString('hex'), 'ff0000ff0000ffff');
  } finally { await fs.destroy(); }
});
