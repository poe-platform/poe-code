import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand } from './media.js';
import fixture from '../../mp4-ast/src/fixtures/mp4-demux-order.json' with { type: 'json' };

for (const entry of fixture.cases) {
  for (const selection of [undefined, 'v:0']) {
    it(`emits native MP4 demux order: ${entry.name}, selection=${selection ?? 'all'}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const bytes = Buffer.from(entry.hex, 'hex');
      try {
        await writeFuseFile(fs, '/in.mp4', bytes);
        let stdout = '', stderr = '';
        const result = await createFfprobeCommand().execute({
          command: 'ffprobe', ...createCommandArguments([
            '-v', 'error', '-show_data_hash', 'sha256',
            '-show_entries', 'packet=stream_index,pts,dts,pts_time,dts_time,duration_time,size,flags,data_hash',
            ...(selection ? ['-select_streams', selection] : []), '-of', 'json', '/in.mp4'
          ]),
          fs, cwd: '/', env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe('');
        expect(JSON.parse(stdout).packets).toEqual(entry.packets.filter(row => !selection || row.stream_index === 0));
        expect(await readFuseFile(fs, '/in.mp4')).toEqual(new Uint8Array(bytes));
      } finally { await fs.destroy(); }
    });
  }
}
