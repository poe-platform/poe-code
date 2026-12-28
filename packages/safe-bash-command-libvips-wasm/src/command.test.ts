import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createVipsCommand, createVipsCommands, preloadVipsWasm, vipsCommands, type VipsLimits } from './index.js';

before(() => preloadVipsWasm(new URL('../dist/runtime/', import.meta.url)));

async function run(name: string, args: string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, limits: Partial<VipsLimits> = {}, overrides: Partial<CommandContext> = {}) {
  const command = createVipsCommands({ limits }).find(command => command.name === name)!;
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await command.execute({ command: name, args, fs, cwd: '/', env: {}, stdin: toByteSource(''),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000), ...overrides });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

const pixels = Buffer.concat([Buffer.from('P6\n32 16\n255\n'), Buffer.from(Array(32 * 16).fill([255, 0, 0]).flat())]);

test('upstream vips converts PNG, JPEG, TIFF and WebP and preserves image dimensions', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.ppm', pixels);
    for (const extension of ['png', 'jpg', 'tif', 'webp']) {
      const filename = '/image.' + extension;
      const result = await run('vips', ['copy', '/input.ppm', filename], fs);
      assert.equal(result.exitCode, 0, result.stderr);
      const bytes = await readFuseFile(fs, filename);
      assert.ok(bytes.length > 20);
      if (extension === 'png') assert.deepEqual([...bytes.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
      if (extension === 'jpg') assert.deepEqual([...bytes.slice(0, 2)], [255, 216]);
      assert.equal((await run('vipsheader', ['-f', 'width', filename], fs)).stdout.trim(), '32');
      assert.equal((await run('vipsheader', ['-f', 'height', filename], fs)).stdout.trim(), '16');
    }
    assert.equal((await run('vips', ['avg', '/input.ppm'], fs)).stdout.trim(), '85.000000');
    // Omit EXIF resolution metadata so it cannot override the native header edit.
    assert.equal((await run('vips', ['copy', '/input.ppm', '/native.v[keep=none]'], fs)).exitCode, 0);
    const edited = await run('vipsedit', ['--xres=123', '/native.v'], fs);
    assert.equal(edited.exitCode, 0, edited.stderr);
    assert.equal((await run('vipsheader', ['-f', 'xres', '/native.v'], fs)).stdout.trim(), '123');
  } finally { await fs.destroy(); }
});

test('upstream resize and thumbnail parse their real command options', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.ppm', pixels);
    const resize = await run('vips', ['resize', '/input.ppm', '/resized.png', '0.5', '--kernel=nearest'], fs);
    assert.equal(resize.exitCode, 0, resize.stderr);
    assert.equal((await run('vipsheader', ['-f', 'width', '/resized.png'], fs)).stdout.trim(), '16');
    assert.equal((await run('vipsheader', ['-f', 'height', '/resized.png'], fs)).stdout.trim(), '8');
    const thumb = await run('vipsthumbnail', ['/input.ppm', '--size=8x8', '--output=/thumbnail.jpg'], fs);
    assert.equal(thumb.exitCode, 0, thumb.stderr);
    assert.equal((await run('vipsheader', ['-f', 'width', '/thumbnail.jpg'], fs)).stdout.trim(), '8');
    assert.equal((await run('vipsheader', ['-f', 'height', '/thumbnail.jpg'], fs)).stdout.trim(), '4');
  } finally { await fs.destroy(); }
});

test('malformed images and unsupported operations return errors and permit recovery', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/broken.png', new TextEncoder().encode('not an image'));
    assert.notEqual((await run('vips', ['copy', '/broken.png', '/output.jpg'], fs)).exitCode, 0);
    assert.notEqual((await run('vips', ['not-an-operation'], fs)).exitCode, 0);
    const version = await run('vips', ['--version'], fs);
    assert.equal(version.exitCode, 0, version.stderr);
    assert.ok(version.stdout.includes('vips-8.19.0'));
    assert.equal((await run('vipsedit', ['--help'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('input, output, file and operation budgets bound real engine work', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/input.ppm', pixels);
    for (const [limits, args, diagnostic] of [
      [{ maxInputBytes: 8 }, ['copy', '/input.ppm', '/input-limited.png'], 'input limit exceeded'],
      [{ maxOutputBytes: 8 }, ['--help'], 'output limit exceeded'],
      [{ maxFileBytes: 8 }, ['copy', '/input.ppm', '/file-limited.png'], 'file'],
      [{ maxOperations: 1 }, ['copy', '/input.ppm', '/operations-limited.png'], 'operation limit exceeded'],
    ] as const) {
      const result = await run('vips', [...args], fs, limits);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes(diagnostic), result.stderr);
    }
    assert.equal((await run('vips', ['--version'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('cancellation preserves the caller reason and releases the memory reservation', async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error('cancel libvips');
  let released = 0;
  try {
    await assert.rejects(run('vips', ['--version'], fs, {}, { signal: AbortSignal.abort(reason) }), error => error === reason);
    const controller = new AbortController();
    await assert.rejects(run('vips', ['--help'], fs, {}, {
      signal: controller.signal,
      stdout: { async write() { controller.abort(reason); } },
      memoryBudget: { reserve(bytes) { assert.equal(bytes, 256 * 1024 * 1024 + 2 * 65536); return () => { released++; }; } },
    }), error => error === reason);
    assert.equal(released, 1);
    assert.equal((await run('vips', ['--version'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('plugin registers upstream commands with explicit replacement policy', async () => {
  assert.equal(createVipsCommand().name, 'vips');
  for (const replace of [false, true]) {
    const registrations: unknown[] = [];
    const plugin = vipsCommands({ replace });
    await plugin.setup({ commands: { register(command, options) { registrations.push([command.name, options]); } } } as Parameters<typeof plugin.setup>[0]);
    assert.deepEqual(registrations, ['vips', 'vipsheader', 'vipsthumbnail', 'vipsedit'].map(name => [name, { replace }]));
  }
});

test('large image computation observes the deadline and leaves the runtime reusable', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run('vips', ['black', '/large.png', '50000', '50000'], fs, { timeoutMs: 500 });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes('deadline exceeded'), result.stderr);
    assert.equal((await run('vips', ['--version'], fs)).exitCode, 0);
  } finally { await fs.destroy(); }
});
