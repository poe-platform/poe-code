import assert from 'node:assert/strict';
import { before, it } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs';
import { createFfmpegCommand, preloadFfmpegWasm } from './index.js';

before(() => preloadFfmpegWasm(new URL('../dist/runtime/', import.meta.url)));

const gray = Buffer.from(
  '00112233445566771d2e3f50617283943a4b5c6d7e8fa0b15768798a9bacbdce748596a7b8c9daeb91a2b3c4d5e6f7081f304152637485963c4d5e6f8091a2b3596a7b8c9daebfd0768798a9bacbdced93a4b5c6d7e8f90ab0c1d2e3f4051627',
  'hex'
);

async function run(input: Buffer, format: string, enable: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in', input);
    let stderr = '';
    const result = await createFfmpegCommand().execute({
      fs, command: 'ffmpeg',
      args: ['-v', 'info', '-f', 'rawvideo', '-pixel_format', format, '-video_size', '8x6',
        '-framerate', '2', '-i', '/in', '-filter_complex',
        `[0:v][loop]feedback=x=6:y=4:w=3:h=3${enable}[out][crop];[crop]${filter}[loop]`,
        '-map', '[out]', '-frames:v', '2', '-fps_mode', 'passthrough', '-pix_fmt', format, '-f', 'rawvideo', '/out'],
      cwd: '/', env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, '/in')), input);
    const output = Buffer.from(await readFuseFile(fs, '/out'));
    assert.equal(output.length, input.length);
    return output;
  } finally {
    await fs.destroy();
  }
}

for (const format of ['gray', 'rgb24']) {
  const channels = format === 'gray' ? 1 : 3;
  const input = channels === 1 ? gray : Buffer.from(Array.from(gray).flatMap(value => [value, (value + 37) % 256, 255 - value]));

  it(`feedback enable=1 preserves both ${format} frames exactly like the default timeline`, async () => {
    assert.deepEqual(await run(input, format, '', 'null'), input);
    assert.deepEqual(await run(input, format, ':enable=1', 'null'), input);
  });

  it(`feedback enable=0 bypasses a pixel-changing ${format} return branch`, async () => {
    const expected = Buffer.from(input);
    // The 3x3 rectangle is clamped from (6,4) to (5,3) within each 8x6 frame.
    for (let n = 0; n < 2; n++) for (let y = 3; y < 6; y++) for (let x = 5; x < 8; x++) {
      for (let c = 0; c < channels; c++) {
        const index = ((n * 6 + y) * 8 + x) * channels + c;
        expected[index] = 255 - input[index]!;
      }
    }
    assert.deepEqual(await run(input, format, ':enable=1', 'negate'), expected);
    assert.deepEqual(await run(input, format, ':enable=0', 'negate'), input);
  });
}
