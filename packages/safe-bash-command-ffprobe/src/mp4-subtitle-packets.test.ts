import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, evalSyncFfprobe } from './media.js';
import { packetHexRows } from './packet-data.js';
import oracle from './fixtures/mp4-ast/subtitle-packets.json' with { type: 'json' };

for (const fixture of oracle) for (const padded of [false, true]) for (const route of padded ? ['file'] : ['file', 'sync']) {
  it(`dumps and hashes native tx3g packets: ${fixture.name}, padded=${padded}, ${route}`, async () => {
    const original = readFileSync(new URL(`./fixtures/mp4-ast/subtitle-${fixture.name}.mp4`, import.meta.url));
    const free = Buffer.alloc(padded ? 300008 : 0);
    if (padded) { free.writeUInt32BE(free.length); free.write('free', 4); }
    const bytes = Buffer.concat([original, free]);
    const args = ['-v', 'error', '-select_streams', 's:0', '-show_packets', '-show_streams', '-show_data',
      '-show_data_hash', 'sha256', '-of', 'json', '/input.mp4'];
    let output = '', error = '';
    if (route === 'sync') output = evalSyncFfprobe(undefined, args, () => bytes) ?? '';
    else {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, '/input.mp4', bytes);
      const result = await createFfprobeCommand().execute({
        command: 'ffprobe', ...createCommandArguments(args), cwd: '/', env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
      });
      expect(error).toBe('');
      expect(result.exitCode).toBe(0);
    }
    const { packets, streams } = JSON.parse(output);
    expect(streams[0]).toMatchObject({ codec_type: 'subtitle', codec_name: 'mov_text' });
    expect(packets).toHaveLength(fixture.packets.length);
    fixture.packets.forEach((expected, i) => expect(packets[i]).toMatchObject({
      codec_type: 'subtitle', stream_index: 0, pos: String(expected.pos), size: String(expected.size),
      pts: expected.pts, dts: expected.pts, duration: expected.duration,
      pts_time: (expected.pts / 1000).toFixed(6), duration_time: (expected.duration / 1000).toFixed(6),
      data: '\n' + [...packetHexRows(Buffer.from(expected.hex, 'hex'))].join(''),
      data_hash: 'SHA256:' + expected.sha256
    }));
  });
}
