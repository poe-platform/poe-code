import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, evalSyncFfprobe } from './media.js';

const cases = JSON.parse(readFileSync(new URL('../../mp4-ast/src/fixtures/mdcv/expected.json', import.meta.url), 'utf8')) as {
  name: string; expected: { streams: { index: number; side_data_list: Record<string, unknown>[] }[] };
}[];
for (const { name, expected } of cases) {
  const bytes = readFileSync(new URL(`../../mp4-ast/src/fixtures/mdcv/${name}.mp4`, import.meta.url));
  const sideData = expected.streams[0]!.side_data_list;
  for (const [selection, stream] of [
    ['stream=index:stream_side_data', expected.streams[0]],
    ['stream=index:stream_side_data=side_data_type', { index: 0, side_data_list: sideData.map(({ side_data_type }) => ({ side_data_type })) }],
    ['stream=width,height', { width: 32, height: name.startsWith('nonuniform') ? 24 : 16, side_data_list: sideData.map(() => ({})) }]
  ] as const) it(`selects MP4 ${name} HDR metadata with ${selection} on sync and source paths`, async () => {
    const args = ['-v', 'error', '-show_entries', selection, '-of', 'json', '/in.mp4'];
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!).streams).toEqual([stream]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/in.mp4', bytes);
    let output = '';
    const result = await createFfprobeCommand().execute({
      command: 'ffprobe', ...createCommandArguments(args), cwd: '/', env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(output).streams).toEqual([stream]);
  });
}
