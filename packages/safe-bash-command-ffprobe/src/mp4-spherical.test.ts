import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, evalSyncFfprobe } from './media.js';

// Recorded FFprobe 5.1.4 fields; 7.x also emits the empty stream_groups section.
const root = new URL('../../mp4-ast/src/fixtures/spherical/', import.meta.url);
const cases = JSON.parse(readFileSync(new URL('expected.json', root), 'utf8')) as {
  name: string; expected: { streams: { index: number; side_data_list: Record<string, unknown>[] }[] };
}[];
for (const { name, expected } of cases) it(`selects MP4 ${name} spherical side data on file and stdin routes`, async () => {
  const bytes = readFileSync(new URL(`${name}.mp4`, root));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/in.mp4', bytes);
  for (const entries of ['stream=index:stream_side_data', 'stream=index:stream_side_data=side_data_type', 'stream=width,height']) {
    const sideData = expected.streams[0]!.side_data_list;
    const streams = entries === 'stream=width,height'
      ? [{ width: 32, height: name.startsWith('nonuniform') ? 24 : 16, side_data_list: sideData.map(() => ({})) }]
      : [{ index: 0, side_data_list: entries.endsWith('=side_data_type') ? sideData.map(({ side_data_type }) => ({ side_data_type })) : sideData }];
    for (const target of ['/in.mp4', '-']) {
      const args = ['-v', 'error', '-show_entries', entries, '-of', 'json', target];
      let output = '';
      const result = await createFfprobeCommand().execute({
        command: 'ffprobe', ...createCommandArguments(args), cwd: '/', env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
      });
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(output).streams).toEqual(streams);
      expect(JSON.parse(evalSyncFfprobe(target === '-' ? bytes : undefined, args, () => bytes)!).streams).toEqual(streams);
    }
  }
});
