import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand } from './media.js';

for (const stdin of [false, true]) {
  it(`reports native Matroska DisplayUnit=3 stream and frame aspect ratios (stdin=${stdin})`, async () => {
    const bytes = readFileSync(new URL('./fixtures/mp4-ast/display-unit-ratio.mkv', import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/clip.mkv', bytes);
    let output = '', diagnostic = '';
    const result = await createFfprobeCommand().execute({
      command: 'ffprobe', ...createCommandArguments(['-v', 'error', '-show_frames', '-show_entries',
        'stream=width,height,sample_aspect_ratio,display_aspect_ratio:frame=width,height,sample_aspect_ratio',
        '-of', 'json', stdin ? '-' : '/clip.mkv']),
      cwd: '/', env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    const probe = JSON.parse(output);
    const frame = { width: 64, height: 48, sample_aspect_ratio: '4:3' };
    expect(probe.frames).toEqual([{ ...frame, side_data_list: [{}] }, frame]);
    expect(probe.streams).toEqual([{ ...frame, display_aspect_ratio: '16:9' }]);
  });
}

// Recorded FFprobe 5.1.4 WASM ratios, matching FFmpeg n7.0.2 display units.
for (const unit of [0, 1, 2, 3]) {
  it(`reports Matroska DisplayUnit=${unit} stream ratios without decoding pictures`, async () => {
    const bytes = readFileSync(new URL('./fixtures/mp4-ast/display-unit-ratio.mkv', import.meta.url));
    const offset = bytes.indexOf(Buffer.from([0x54, 0xb2, 0x81, 0x03]));
    expect(offset).toBeGreaterThanOrEqual(0);
    bytes[offset + 3] = unit;
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/in.mkv', bytes);
    let output = '', diagnostic = '';
    let decodedFrames: number | undefined;
    const result = await createFfprobeCommand({
      limits: { maxMemoryBytes: 4194304, maxInputBytes: bytes.length, maxOutputBytes: 8192, maxCpuMs: 1000 },
      onMetrics: metrics => { decodedFrames = metrics.decodedFrames; }
    }).execute({
      command: 'ffprobe', ...createCommandArguments(['-v', 'error', '-select_streams', 'v', '-show_entries',
        'stream=index,sample_aspect_ratio,display_aspect_ratio:stream_side_data=side_data_type',
        '-of', 'json', '/in.mkv']),
      cwd: '/', env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(diagnostic).toBe('');
    expect(decodedFrames).toBe(0);
    expect(JSON.parse(output).streams).toEqual([{
      index: 0, sample_aspect_ratio: '4:3', display_aspect_ratio: '16:9'
    }]);
  });
}
