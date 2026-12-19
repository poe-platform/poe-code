import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand } from './media.js';

// Recorded FFprobe 5.1.4: MP4 shortens packet duration; Matroska discards samples.
for (const [extension, duration, samples, padding] of [
  ['mp4', 792, 960, undefined], ['mkv', 20, 792, 168]
] as const) {
  it(`preserves decoded Opus samples unless explicitly discarded: ${extension}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/opus-remux.${extension}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/input', bytes);
    let output = '', diagnostic = '';
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
    } }).execute({
      command: 'ffprobe', ...createCommandArguments(['-v', 'error', '-select_streams', 'a', '-show_entries',
        'packet=duration:packet_side_data=discard_padding:frame=nb_samples', '-of', 'json', '/input']),
      cwd: '/', env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    const rows = JSON.parse(output).packets_and_frames;
    expect(rows).toHaveLength(76);
    expect(rows.slice(-2)).toEqual([
      { type: 'packet', duration, ...(padding === undefined ? {} : { side_data_list: [{ discard_padding: padding }] }) },
      { type: 'frame', nb_samples: samples }
    ]);
  });
}
