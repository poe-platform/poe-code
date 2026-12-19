import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7 source-model PCM16: initial gain is the maximum expansion.
// Each row is four stereo frames: input, RMS-limited output, option-free output.
// Quiet/loud transitions exercise independent channel gains and the peak cap.
const periods = [
  [1024, -2048, 1792, -3584, 1792, -3584],
  [-1024, 2048, -1536, 3072, -1536, 3072],
  [1024, -2048, 1280, -2560, 1280, -2560],
  [-1024, 2048, -1024, 2048, -1024, 2048],
  [1024, -2048, 768, -1536, 768, -1536],
  [-1024, 2048, -512, 1024, -512, 1024],
  [1024, -2048, 512, -1024, 512, -1024],
  [-1024, 2048, -512, 1024, -512, 1024],
  [8192, -16384, 5120, -8192, 5120, -10240],
  [-8192, 16384, -6144, 8192, -6144, 12288],
  [8192, -16384, 7168, -8192, 7168, -14336],
  [-8192, 16384, -8192, 8192, -8192, 16384],
  [8192, -16384, 8192, -8192, 9216, -16384],
  [-8192, 16384, -8192, 8192, -10240, 16384],
  [24576, -6144, 8192, -3840, 16384, -6912],
  [-24576, 6144, -8192, 4608, -16384, 7680],
  [24576, -6144, 8192, -5376, 16384, -8448],
  [-6144, 2048, -2816, 1280, -4864, 2304],
  [6144, -2048, 3584, -1024, 5632, -1792],
  [-6144, 2048, -4352, 1024, -6400, 1280],
  [6144, -2048, 5120, -1024, 7168, -1024],
  [-6144, 2048, -5888, 1024, -7936, 1024],
  [6144, -2048, 6656, -1024, 8704, -1024],
  [-1024, 2048, -853, 1024, -1195, 1024],
  [1024, -2048, 597, -1024, 939, -1024],
  [-1024, 2048, -512, 1024, -683, 1024],
  [1024, -2048, 512, -1024, 512, -1024],
  [-1024, 2048, -512, 1024, -512, 1024],
  [1024, -2048, 512, -1024, 512, -1024]
];
const [input, limited, control] = [0, 2, 4].map(column => {
  const pcm = Buffer.alloc(periods.length * 4 * 4);
  for (const [period, values] of periods.entries()) {
    for (let frame = 0; frame < 4; frame++) {
      pcm.writeInt16LE(values[column]!, (period * 4 + frame) * 4);
      pcm.writeInt16LE(values[column + 1]!, (period * 4 + frame) * 4 + 2);
    }
  }
  return pcm;
});

test("bundled speechnorm caps period RMS with rms and m, and zero disables the cap", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/in", input!);
  for (const [option, expected] of [
    ["rms=0.25", limited], ["m=0.25", limited],
    ["rms=0", control], ["m=0", control], ["", control],
    ["rms=0.25:enable=0", input], ["m=0.25:enable=1", limited]
  ] as const) {
    const filter = `speechnorm=peak=0.5:expansion=2:compression=2:threshold=0.125:fall=0.25:raise=0.125${option ? `:${option}` : ""}`;
    const result = await shell.exec(`ffmpeg -v error -y -f s16le -ar 8000 -ac 2 -i /in -af ${filter} -f s16le /out`);
    assert.equal(result.exitCode, 0, `${option}: ${result.stderr}`);
    assert.equal(result.stderr, "", option);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, option);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
