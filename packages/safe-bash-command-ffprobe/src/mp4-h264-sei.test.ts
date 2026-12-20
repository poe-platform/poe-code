import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand } from './media.js';

// Recorded FFprobe outputs: unregistered user data belongs only to frame zero.
for (const fixture of ['nonuniform', 'h264-tff', 'h264-bff']) {
  for (const selection of ['frame=width:frame_side_data', 'frame=width:frame_side_data=side_data_type', 'frame=width:frame_side_data=', 'frame=width']) {
    it(`projects ${selection} for ${fixture}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${fixture}.mp4`, import.meta.url));
        await writeFuseFile(fs, '/in.mp4', bytes);
        let stdout = '', stderr = '';
        const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000 } }).execute({
          command: 'ffprobe', ...createCommandArguments(['-v', 'error', '-show_entries', selection, '-of', 'json', '/in.mp4']),
          fs, cwd: '/', env: {}, signal: new AbortController().signal,
          stdin: { async *[Symbol.asyncIterator]() {} },
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        expect(JSON.parse(stdout)).toEqual({ frames: Array.from({ length: fixture === 'nonuniform' ? 5 : 2 }, (_, i) => ({
          width: 32,
          ...(i === 0 ? { side_data_list: [selection.endsWith('frame_side_data') || selection.endsWith('side_data_type')
            ? { side_data_type: 'H.26[45] User Data Unregistered SEI message' } : {}] } : {})
        })) });
      } finally { await fs.destroy(); }
    });
  }
}
