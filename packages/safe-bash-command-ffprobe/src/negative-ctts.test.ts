import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand } from './media.js';

it('reports negative MP4 composition-offset DTS without changing packet PTS', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/in.mp4', readFileSync(new URL('./fixtures/ctts-signed.mp4', import.meta.url)));
  let stdout = '', stderr = '';
  try {
    const result = await createFfprobeCommand().execute({
      command: 'ffprobe', ...createCommandArguments(['-v', 'error', '-show_packets', '-of', 'json', '/in.mp4']),
      cwd: '/', env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    const packets = JSON.parse(stdout).packets;
    expect(packets.map((p: { dts: number }) => p.dts)).toEqual([-100, 0, 100, 200, 300, 400]);
    expect(packets.map((p: { pts: number }) => p.pts)).toEqual([0, 300, 100, 200, 500, 400]);
  } finally { await fs.destroy(); }
});
