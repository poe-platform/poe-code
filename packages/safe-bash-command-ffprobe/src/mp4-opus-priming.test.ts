import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand } from './media.js';

for (const route of ['file', 'stdin', 'stream']) {
  it(`reports Opus MP4 priming in packet and frame rows: ${route}`, async () => {
    const bytes = readFileSync(new URL('./fixtures/mp4-ast/opus-remux.mp4', import.meta.url));
    const base = createMemoryFuseFileSystem();
    await writeFuseFile(base, '/input.mp4', bytes);
    const fs = route === 'stream' ? new Proxy(base, { get(target, key) {
      if (key === 'openSnapshot' || key === 'openReadRange') return undefined;
      if (key === 'fileInfo') return async (...args: Parameters<NonNullable<typeof target.fileInfo>>) => ({ ...await target.fileInfo!(...args), seekable: false });
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } }) : base;
    let output = '', diagnostic = '';
    const result = await createFfprobeCommand({ limits: {
      maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
    } }).execute({
      command: 'ffprobe', ...createCommandArguments(['-v', 'error', '-show_entries',
        'packet=pts,dts:packet_side_data=side_data_type,skip_samples,discard_padding:frame=pts,pkt_dts,best_effort_timestamp,nb_samples',
        '-of', 'json', route === 'stdin' ? '-' : '/input.mp4']),
      cwd: '/', env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(0);
    const rows = JSON.parse(output).packets_and_frames;
    expect(rows).toHaveLength(76);
    expect(rows.slice(0, 4)).toEqual([
      { type: 'packet', pts: -312, dts: -312, side_data_list: [{ side_data_type: 'Skip Samples', skip_samples: 312, discard_padding: 0 }] },
      { type: 'frame', pts: 0, pkt_dts: 0, best_effort_timestamp: 0, nb_samples: 648 },
      { type: 'packet', pts: 648, dts: 648 },
      { type: 'frame', pts: 648, pkt_dts: 648, best_effort_timestamp: 648, nb_samples: 960 }
    ]);
    expect(rows.at(-1)).toEqual({ type: 'frame', pts: 35208, pkt_dts: 35208, best_effort_timestamp: 35208, nb_samples: 960 });
  });
}
