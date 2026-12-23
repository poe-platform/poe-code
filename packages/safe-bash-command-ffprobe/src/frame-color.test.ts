import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { createCommandArguments } from 'safe-bash-contracts/command';
import { createFfprobeCommand, evalSyncFfprobe } from './media.js';
import fixtures from '../../mp4-ast/src/fixtures/frame-color.json' with { type: 'json' };

for (const mode of ['file', 'stdin', 'sync']) {
  for (const selected of [false, true]) {
    it(`selects decoded H.264 frame color via ${mode}, selected=${selected}`, async () => {
      const fixture = fixtures.find(fixture => fixture.name === 'hdr-copy-swap')!;
      const bytes = Buffer.from(fixture.inputBase64, 'base64');
      const fields = selected ? ['color_range', 'chroma_location'] : Object.keys(fixture.frames[0]!);
      const args = ['-v', 'error', '-show_entries', `frame=${fields.join(',')}`, '-of', 'json', mode === 'file' ? '/clip.mp4' : '-'];
      let stdout = '', stderr = '';
      if (mode === 'sync') stdout = evalSyncFfprobe(bytes, args)!;
      else {
        const fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, '/clip.mp4', bytes);
          const result = await createFfprobeCommand().execute({
            command: 'ffprobe', ...createCommandArguments(args), cwd: '/', env: {}, fs,
            signal: new AbortController().signal,
            stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
            stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
            stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
          });
          expect(result.exitCode, stderr).toBe(0);
        } finally { await fs.destroy(); }
      }
      // Empty selected side-data sections are a separate FFprobe compatibility issue.
      const frames = JSON.parse(stdout).frames.map(({ side_data_list: _sideData, ...frame }: Record<string, unknown>) => frame);
      expect(frames).toEqual(fixture.frames.map(frame => Object.fromEntries(Object.entries(frame).filter(([key]) => fields.includes(key)))));
      expect(JSON.parse(stdout)).not.toHaveProperty('streams');
    });
  }
}
