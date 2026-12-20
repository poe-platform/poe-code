import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, evalSyncFfprobe } from './media.js';

const bytes = readFileSync(new URL('../../mp4-ast/src/fixtures/st3d-movie-rotation.mp4', import.meta.url));
for (const [selection, expected] of [
  ['stream=index:stream_side_data', { index: 0, side_data_list: [
    { side_data_type: 'Display Matrix', displaymatrix: '\n00000000:            0      -65536           0\n00000001:        65536           0           0\n00000002:            0           0  1073741824\n', rotation: 90 },
    { side_data_type: 'Stereo 3D', type: 'side by side', inverted: 0 }
  ] }],
  ['stream=index:stream_side_data=side_data_type', { index: 0, side_data_list: [
    { side_data_type: 'Display Matrix' }, { side_data_type: 'Stereo 3D' }
  ] }],
  ['stream=width,height', { width: 32, height: 16, side_data_list: [{}, {}] }]
] as const) {
  it(`selects MP4 stereo side data with ${selection} on sync and source paths`, async () => {
    const args = ['-v', 'error', '-show_entries', selection, '-of', 'json', '/in.mp4'];
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!).streams).toEqual([expected]);
    const fs = createMemoryFuseFileSystem();
    try {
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
      expect(JSON.parse(output).streams).toEqual([expected]);
    } finally { await fs.destroy(); }
  });
}
