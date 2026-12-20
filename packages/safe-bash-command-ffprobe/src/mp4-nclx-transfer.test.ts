import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, evalSyncFfprobe } from './media.js';

const bytes = readFileSync(new URL('../../mp4-ast/src/fixtures/nclx-transfer.mp4', import.meta.url));
const expected = [{ pix_fmt: 'yuv420p', color_range: 'tv', color_space: 'bt709', color_transfer: 'bt470m', color_primaries: 'bt709' }];
const args = ['-v', 'error', '-show_entries', 'stream=color_primaries,color_transfer,color_space,color_range,pix_fmt', '-of', 'json', '/in.mp4'];

it('uses FFprobe transfer names on the synchronous path', () => {
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!).streams).toEqual(expected);
});

it('uses FFprobe transfer names within metadata-only source budgets', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in.mp4', bytes);
    const metrics: { peakMemoryBytes: number; decodedFrames: number }[] = [];
    let stdout = '', stderr = '';
    const result = await createFfprobeCommand({
      limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8 * 1024 * 1024, maxCpuMs: 1000 },
      onMetrics(stats) { metrics.push(stats); }
    }).execute({
      command: 'ffprobe', ...createCommandArguments(args), cwd: '/', env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe('');
    expect(JSON.parse(stdout).streams).toEqual(expected);
    expect(metrics).toHaveLength(1);
    expect(metrics[0]!.decodedFrames).toBe(0);
    expect(metrics[0]!.peakMemoryBytes).toBeLessThanOrEqual(8 * 1024 * 1024);
  } finally { await fs.destroy(); }
});
