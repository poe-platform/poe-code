import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, evalSyncFfprobe } from './media.js';

// FFprobe 5.1.4 recorded both flags as zero for each of these two-frame clips,
// including VP8 with interlaced container declarations.
for (const name of ['vp8-field-normal', 'vp8-field-top', 'vp8-field-bottom', 'display-unit-ratio']) {
  for (const mixed of [false, true]) it(`projects Matroska frame flags: ${name}, mixed=${mixed}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${name}.mkv`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/clip.mkv', bytes);
    const args = ['-v', 'error', '-select_streams', 'v', '-show_entries',
      `frame=interlaced_frame,top_field_first${mixed ? ',pts,stream_index,key_frame' : ''}`,
      '-of', 'json', '/clip.mkv'];
    let output = '', diagnostic = '';
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 4 * 1024 * 1024, maxInputBytes: bytes.length,
      maxOutputBytes: 8192, maxCpuMs: 1000, maxFrames: 2
    } }).execute({
      command: 'ffprobe', ...createCommandArguments(args), cwd: '/', env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    const expected = [0, 500].map(pts => ({ interlaced_frame: 0, top_field_first: 0,
      ...(mixed ? { pts, stream_index: 0, key_frame: 1 } : {}) }));
    for (const text of [output, evalSyncFfprobe(undefined, args, () => bytes)!]) {
      const frames: Record<string, unknown>[] = JSON.parse(text).frames;
      // AVC may also carry independently projected SEI side-data rows.
      expect(frames.map(frame => Object.fromEntries(Object.entries(frame)
        .filter(([key]) => key !== 'side_data_list')))).toEqual(expected);
    }
  });
}
