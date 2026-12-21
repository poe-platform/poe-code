import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs';
import { Shell } from '../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { ffmpegCommands } from '../src/commands/ffmpeg/index.js';

test('bundled FFmpeg accepts independent feedback input and preserves native FIFO EOF', async () => {
  const main = Buffer.from('00112233445566771d2e3f50617283943a4b5c6d7e8fa0b15768798a9bacbdce748596a7b8c9daeb91a2b3c4d5e6f7081f304152637485963c4d5e6f8091a2b3596a7b8c9daebfd0768798a9bacbdced93a4b5c6d7e8f90ab0c1d2e3f4051627', 'hex');
  const feed = Buffer.from('648db6719ac37ea7d077a0c984add691bae3', 'hex');
  // Patched FFmpeg 8.0.1 drains both complete frames despite trailing partial return input.
  const expected = Buffer.from('00112233445566771d648db6617283943a719ac37e8fa0b1577ea7d09bacbdce748596a7b8c9daeb91a2b3c4d5e6f7081f304152637485963c77a0c98091a2b35984add69daebfd07691bae3bacbdced93a4b5c6d7e8f90ab0c1d2e3f4051627', 'hex');
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: '/' }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, '/in', main);
    await writeFuseFile(fs, '/in2', feed);
    const result = await shell.exec("ffmpeg -v info -f rawvideo -pixel_format gray -video_size 8x6 "
      + "-framerate 2 -i /in -f rawvideo -pixel_format gray -video_size 3x3 -framerate 2 -i /in2 "
      + "-filter_complex '[0:v][1:v]feedback=x=1:y=1:w=3:h=3[main][crop];[crop]nullsink' "
      + "-map '[main]' -frames:v 2 -fps_mode passthrough -pix_fmt gray -f rawvideo /out",
    { signal: AbortSignal.timeout(10000) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out')), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in')), main);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in2')), feed);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
