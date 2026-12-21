import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

test('drawtext discovers fonts through the caller Fontconfig configuration', async () => {
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    await mkdirFusePath(fs, '/fonts');
    await writeFuseFile(fs, '/fonts/DejaVuSans.ttf', readFileSync(new URL(
      '../../safe-bash-command-imagemagick/src/fixtures/DejaVuSans.ttf', import.meta.url)));
    await writeFuseFile(fs, '/fonts.conf', new TextEncoder().encode(
      '<?xml version="1.0"?><fontconfig><dir>/fonts</dir><cachedir>/cache</cachedir></fontconfig>'));
    const result = await createFfmpegCommand().execute({
      command: 'ffmpeg', fs, cwd: '/', env: { FONTCONFIG_FILE: '/fonts.conf' },
      signal: AbortSignal.timeout(10000),
      args: ['-v', 'verbose', '-f', 'lavfi', '-i', 'color=c=black:s=64x32:d=0.04',
        '-vf', 'drawtext=font=DejaVu Sans:text=Hello:fontsize=16:fontcolor=white',
        '-frames:v', '1', '-f', 'null', '-'],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.match(stderr, /Using "\/fonts\/DejaVuSans.ttf"/);
  } finally { await fs.destroy(); }
});
