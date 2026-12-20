import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand } from './media.js';

// Recorded FFprobe 5.1.4 JSON; FFmpeg 7.0.2 demux confirms the first packet
// is buffered with unknown duration before AAC decoder initialization.
for (const [entries, first, second] of [
  ['packet=duration,duration_time', {}, { duration: 1024, duration_time: '0.046440' }],
  ['packet=pts,dts,duration,size,pos', { pts: 0, dts: 0, size: '495', pos: '944' },
    { pts: 1024, dts: 1024, duration: 1024, size: '334', pos: '1439' }]
] as const) {
  it(`omits unknown first fragmented AAC duration in ${entries}`, async () => {
    const bytes = readFileSync(new URL('./fixtures/mp4-ast/fragmented-aac.mp4', import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/in.mp4', bytes);
    let output = '', diagnostic = '';
    try {
      const result = await createFfprobeCommand({ limits: {
        maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
      } }).execute({
        command: 'ffprobe', ...createCommandArguments(['-v', 'error', '-show_entries', entries, '-of', 'json', '/in.mp4']),
        cwd: '/', env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      const { packets } = JSON.parse(output);
      expect(packets).toHaveLength(12);
      expect(packets.slice(0, 2)).toEqual([first, second]);
    } finally {
      await fs.destroy();
    }
  });
}
