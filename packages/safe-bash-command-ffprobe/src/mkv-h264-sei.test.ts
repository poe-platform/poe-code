import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs';
import { createCommandArguments } from 'safe-bash-contracts';
import { createFfprobeCommand } from './index.js';

// Recorded FFprobe 5.1.4 (@ffmpeg/core 0.12.10), matching n7.0.2 frame side data.
for (const fields of ['frame=pts:frame_side_data=side_data_type', 'frame=pts', 'frame=pts:frame_side_data=']) {
  it(`preserves Matroska frame SEI projection for ${fields}`, async () => {
    const bytes = readFileSync(new URL('./fixtures/mp4-ast/display-unit-ratio.mkv', import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/in.mkv', bytes);
    let output = '', diagnostic = '', decodedFrames: number | undefined;
    const result = await createFfprobeCommand({
      limits: { maxMemoryBytes: 4194304, maxInputBytes: bytes.length, maxOutputBytes: 8192, maxCpuMs: 1000, maxFrames: 0 },
      onMetrics: metrics => { decodedFrames = metrics.decodedFrames; }
    }).execute({
      command: 'ffprobe', ...createCommandArguments(['-v', 'error', '-select_streams', 'v', '-show_entries', fields, '-of', 'json', '/in.mkv']),
      cwd: '/', env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe('');
    expect(decodedFrames).toBe(0);
    expect(JSON.parse(output)).toEqual({ frames: [
      { pts: 0, side_data_list: [fields.endsWith('side_data_type')
        ? { side_data_type: 'H.26[45] User Data Unregistered SEI message' } : {}] },
      { pts: 500 }
    ] });
  });
}
