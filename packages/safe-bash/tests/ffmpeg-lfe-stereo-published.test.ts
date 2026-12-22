import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output: speaker impulses, signed full-scale and mixed frames.
for (const [channels, options, expected] of [
  [3, "lfe_mix_level=0.5", [24208, 0, 0, 24208, 8559, 8559, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 5645, -2655]],
  [3, "lfe_mix_level=1:rematrix_volume=2", [32767, 0, 0, 32767, 27145, 27145, 32767, 32767, -32768, -32768, 32767, 32767, -32768, -32768, 2, 2, -2, -2, 12045, -1117]],
  [6, "lfe_mix_level=0.5", [11839, 0, 0, 11839, 8372, 8372, 4186, 4186, 8372, 0, 0, 8371, 32767, 32767, -32768, -32768, 20001, 20000, -20001, -20000, 1, 1, -1, -1, 5141, -4309]],
  [6, "lfe_mix_level=1:rematrix_volume=2", [20995, 0, 0, 20995, 14847, 14847, 14847, 14847, 14847, 0, 0, 14846, 32767, 32767, 32767, -32768, 32767, 32767, -32768, -32768, 2, 2, -2, -2, 7147, -9614]],
  [6, "clev=0.25:slev=0.5:lfe_mix_level=0.25", [17006, 0, 0, 17006, 4251, 4251, 3006, 3006, 8502, 0, 0, 8504, 32765, 32767, -32766, -32768, 19999, 20000, -19999, -20000, 1, 1, -1, -1, 5344, -5964]],
  [8, "lfe_mix_level=0.5", [9430, 0, 0, 9430, 6668, 6668, 3334, 3334, 6668, 0, 0, 6668, 6668, 0, 0, 6668, 32767, 32767, -32768, -32768, 20000, 20000, -20000, -20000, 1, 1, -1, -1, 6619, -6208]],
  [8, "lfe_mix_level=1:rematrix_volume=2", [17117, 0, 0, 17117, 12105, 12105, 12105, 12105, 12105, 0, 0, 12105, 12105, 0, 0, 12105, -32768, -32768, 32767, 32767, 32767, 32767, -32768, -32768, 2, 2, -2, -2, 10409, -12877]],
  [8, "clev=0.25:slev=0.5:lfe_mix_level=0.25", [13503, 0, 0, 13503, 3375, 3375, 2386, 2386, 6751, 0, 0, 6751, 6751, 0, 0, 6751, 32765, 32765, -32766, -32766, 19999, 19999, -19999, -19999, 1, 1, -1, -1, 6799, -7544]],
] as const) {
  it(`bundled FFmpeg mixes ${channels} channels to stereo with ${options}`, async t => {
    const frames = [
      ...Array.from({ length: channels }, (_, speaker) => Array.from({ length: channels }, (_, channel) => channel === speaker ? 32767 : 0)),
      ...[32767, -32768, 20000, -20000, 1, -1].map(sample => Array<number>(channels).fill(sample)),
      [5000, -6234, 7468, -8702, 9936, -11170, 12404, -13638].slice(0, channels)
    ];
    const input = Buffer.alloc(frames.length * channels * 2);
    frames.flat().forEach((sample, index) => input.writeInt16LE(sample, index * 2));
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", String(channels), "-i", "/in",
        "-af", `aresample=ochl=stereo:${options}`, "-f", "s16le", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, expected.length * 2);
    assert.deepEqual(expected.map((_, index) => output.readInt16LE(index * 2)), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
