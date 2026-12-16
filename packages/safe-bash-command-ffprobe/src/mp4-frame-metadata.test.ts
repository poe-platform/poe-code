import { expect, it } from 'vitest';
import { createSyntheticMp4, parseMp4, serializeMp4 } from '@poe-code/mp4-ast';
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, evalSyncFfprobe } from './media.js';

for (const input of ['/clip.mp4', '-']) it(`reports established MP4 frame metadata through ${input}`, async () => {
  const doc = parseMp4(createSyntheticMp4({ frameCount: 1, includeAudio: true, channels: 6 }));
  const video = doc.tracks[0]!;
  const bytes = serializeMp4({ ...doc, tracks: [{ ...video,
    codecDescriptions: [{ formatFourCC: 'jpeg', codecName: 'mjpeg', width: video.width, height: video.height }]
  }, doc.tracks[1]!] });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/clip.mp4', bytes);
  const args = ['-v', 'error', '-show_frames', '-show_entries',
    'stream=codec_type,pix_fmt,channels,channel_layout:frame=media_type,pix_fmt,pict_type,channels,channel_layout', '-of', 'json', input];
  let output = '', diagnostic = '';
  const result = await createFfprobeCommand().execute({
    command: 'ffprobe', ...createCommandArguments(args), cwd: '/', env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(diagnostic).toBe('');
  const outputs = [output];
  if (input !== '-') outputs.push(evalSyncFfprobe(undefined, args, () => bytes)!);
  for (const text of outputs) {
    const report = JSON.parse(text);
    expect(report.streams).toEqual([
      { codec_type: 'video' }, { codec_type: 'audio', channels: 6, channel_layout: '5.1' }
    ]);
    expect(report.frames.length).toBeGreaterThan(1);
    expect(report.frames[0]).toEqual({ media_type: 'video' });
    for (const frame of report.frames.slice(1)) {
      expect(frame).toEqual({ media_type: 'audio', channels: 6, channel_layout: '5.1' });
    }
  }
  expect(await readFuseFile(fs, '/clip.mp4')).toEqual(bytes);
  expect((await readFuseDirectory(fs, '/')).map(entry => new TextDecoder().decode(entry.name))).toEqual(['clip.mp4']);
});
