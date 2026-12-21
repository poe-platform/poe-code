import assert from 'node:assert/strict';
import { before, it } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

const main = Buffer.from('00112233445566771d2e3f50617283943a4b5c6d7e8fa0b15768798a9bacbdce748596a7b8c9daeb91a2b3c4d5e6f7081f304152637485963c4d5e6f8091a2b3596a7b8c9daebfd0768798a9bacbdced93a4b5c6d7e8f90ab0c1d2e3f4051627', 'hex');
const feed = Buffer.from('648db6719ac37ea7d077a0c984add691bae3', 'hex');
// Patched native FFmpeg 8.0.1 emits both complete frames despite the trailing partial input.
const expected = Buffer.from('00112233445566771d648db6617283943a719ac37e8fa0b1577ea7d09bacbdce748596a7b8c9daeb91a2b3c4d5e6f7081f304152637485963c77a0c98091a2b35984add69daebfd07691bae3bacbdced93a4b5c6d7e8f90ab0c1d2e3f4051627', 'hex');
// Patched native FFmpeg 8.0.1 records all complete frames before either input's EOF.
const complete = Buffer.from('031425364758697a8b294663cfe0f10213809dba5768798a9bd7f411dff00112233445566778899aabbccddeef00112233445566778899aabb2e4b68ff1021324385a2bf8798a9bacbdcf9160f2031425364758697a8b9cadbecfd0e1f304152', 'hex');
const ordered = Buffer.from(Array.from({ length: 96 }, (_, i) => (i * 17 + 3) % 256));
const returns = Buffer.from(Array.from({ length: 27 }, (_, i) => (i * 29 + 41) % 256));
const cases = [
  { name: 'partial return frame', main, feed, expected },
  { name: 'empty return input', main: ordered, feed: returns.subarray(0, 0), expected: complete.subarray(0, 0) },
  { name: 'shorter return input', main: ordered, feed: returns.subarray(0, 9), expected: complete.subarray(0, 48) },
  { name: 'equal return input', main: ordered, feed: returns.subarray(0, 18), expected: complete },
  { name: 'longer return input', main: ordered, feed: returns, expected: complete },
  { name: 'empty main input', main: ordered.subarray(0, 0), feed: returns, expected: complete.subarray(0, 0) },
  { name: 'shorter main input', main: ordered.subarray(0, 48), feed: returns, expected: complete.subarray(0, 48) }
];

for (const { name, main, feed, expected } of cases) for (const reverse of [false, true]) {
  it(`feedback preserves ${name} (${reverse ? 'return first' : 'main first'})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, '/in', main);
      await writeFuseFile(fs, '/in2', feed);
      let stderr = '';
      const inputs = [
        ['-f', 'rawvideo', '-pixel_format', 'gray', '-video_size', '8x6', '-framerate', '2', '-i', '/in'],
        ['-f', 'rawvideo', '-pixel_format', 'gray', '-video_size', '3x3', '-framerate', '2', '-i', '/in2']
      ];
      if (reverse) inputs.reverse();
      const result = await createFfmpegCommand().execute({
        fs, command: 'ffmpeg',
        args: ['-v', 'info', ...inputs.flat(), '-filter_complex',
          `[${reverse ? 1 : 0}:v][${reverse ? 0 : 1}:v]feedback=x=1:y=1:w=3:h=3[main][crop];[crop]nullsink`,
          '-map', '[main]', '-frames:v', '2', '-fps_mode', 'passthrough', '-pix_fmt', 'gray', '-f', 'rawvideo', '/out'],
        cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/out')), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in')), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in2')), feed);
    } finally {
      await fs.destroy();
    }
  });
}
