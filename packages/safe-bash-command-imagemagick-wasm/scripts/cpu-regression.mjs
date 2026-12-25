import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createMagickCommand, preloadImageMagickWasm } from '../dist/index.js';

const scenario = process.argv[2];
assert.ok(['success', 'abort', 'deadline'].includes(scenario));
const runtime = await preloadImageMagickWasm();
await runtime.module;
const fs = createMemoryFuseFileSystem();
const controller = new AbortController();
const reason = new Error('cancel active ImageMagick CPU work');
let reserved = 0, peak = 0, computing = 0, stopped = 0, timer;
let stdout = '', stderr = '';
try {
  const pixels = Uint8Array.from({ length: 64 * 64 * 3 }, (_, index) => index * 17 % 256);
  await writeFuseFile(fs, '/in.ppm', Buffer.concat([Buffer.from('P6\n64 64\n255\n'), pixels]));
  const start = performance.now();
  const execution = Promise.resolve(createMagickCommand({ limits: {
    memoryBytes: 512 * 1024 * 1024, timeoutMs: scenario === 'deadline' ? 1000 : 5000,
  } }).execute({
    command: 'magick', args: ['/in.ppm', '-resize', scenario === 'success' ? '16x16!' : '512x512!',
      '-statistic', 'Median', scenario === 'success' ? '3x3' : '63x63',
      '-format', '%wx%h', scenario === 'success' ? 'info:' : 'null:'],
    fs: { ...fs, async read(...args) {
      const bytes = await fs.read(...args);
      if (!computing) {
        computing = performance.now();
        if (scenario === 'abort') timer = setTimeout(() => {
          assert.ok(reserved > 0);
          stopped = performance.now();
          controller.abort(reason);
        }, 300);
      }
      return bytes;
    } }, cwd: '/', env: {}, stdin: toByteSource(''), signal: controller.signal,
    memoryBudget: { reserve(bytes) {
      reserved += bytes; peak = Math.max(peak, reserved);
      return () => { reserved -= bytes; };
    } },
    stdout: { async write(bytes) {
      stdout += new TextDecoder().decode(bytes);

    } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  }));
  if (scenario === 'abort') {
    await assert.rejects(execution, error => error === reason);
    assert.ok(stopped - computing >= 290, 'abort must exercise active CPU work');
    assert.ok(performance.now() - stopped < 1500, 'worker retirement must be bounded');
    assert.equal(stderr, '');
  } else {
    assert.equal((await execution).exitCode, scenario === 'success' ? 0 : 1, stderr);
    if (scenario === 'deadline') {
      assert.match(stderr, /Media execution deadline exceeded/);
      assert.ok(performance.now() - start < 2500, 'deadline must retire the worker');
      assert.ok(computing - start < 800, 'deadline must exercise computation after startup');
    } else {
      assert.equal(stdout, '16x16');
      assert.equal(stderr, '');
    }
  }
  assert.ok(computing > 0, 'must read the pixels before cancellation');
  assert.ok(peak > 512 * 1024 * 1024);
  assert.equal(reserved, 0, 'worker retirement must release all reservations');
  console.log(`ImageMagick ${scenario} passed`);
} finally {
  clearTimeout(timer);
  await fs.destroy();
}
