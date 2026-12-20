import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, evalSyncFfprobe } from './media.js';
import fixture from '../../mp4-ast/src/fixtures/mp4-pasp.json' with { type: 'json' };

it('reports bounded MP4 pixel and display ratios for file, stdin and sync probes', async () => {
  const bytes = Buffer.from(fixture.inputBase64, 'base64');
  const { spacing, expected } = fixture.cases[2]!;
  const offset = bytes.indexOf('pasp');
  spacing.forEach((value, index) => bytes.writeUInt32BE(value, offset + 4 + index * 4));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/in.mp4', bytes);
  const frames = Array.from({ length: 5 }, () => ({ sample_aspect_ratio: expected.sample_aspect_ratio }));
  for (const target of ['/in.mp4', '-']) {
    const args = ['-v', 'error', '-show_entries',
      'stream=width,height,sample_aspect_ratio,display_aspect_ratio:frame=sample_aspect_ratio', '-of', 'json', target];
    let stdout = '', stderr = '';
    const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } }).execute({
      command: 'ffprobe', ...createCommandArguments(args), cwd: '/', env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ streams: [expected], frames });
    expect(JSON.parse(evalSyncFfprobe(target === '-' ? bytes : undefined, args, () => bytes)!))
      .toMatchObject({ streams: [expected], frames });
  }
});
