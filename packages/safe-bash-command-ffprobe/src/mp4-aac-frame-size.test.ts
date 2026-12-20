import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand } from './media.js';

// Recorded FFprobe 5.1.4 output: the final AAC packet duration does not trim
// the decoded transform. The buffer/source implementations are covered by mp4-ast.
for (const [file, count] of [['aac-copy.m4a', 34], ['fragmented-aac.mp4', 12]] as const) {
  it(`reports full AAC-LC frame sizes in ${file}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${file}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/input', bytes);
    let output = '', diagnostic = '';
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
    } }).execute({
      command: 'ffprobe', ...createCommandArguments([
        '-v', 'error', '-select_streams', 'a', '-show_entries', 'frame=nb_samples', '-of', 'json', '/input'
      ]), cwd: '/', env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    expect(JSON.parse(output)).toEqual({ frames: Array.from({ length: count }, () => ({ nb_samples: 1024 })) });
  });
}
