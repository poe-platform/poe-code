import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded with FFmpeg 7.0.2. Interleaved output order is FL, FR, FC, LFE,
// BL, BR, SL, SR. Longer references sample both sides of overlap boundaries.
for (const [layout, hash, samples] of [
  ["5.1(side)", "cc1e2d405a26823c0bfcdbd3dcc2e0cbd18912664d7758f298e363ac7cec760c", [
    [44, -62, 0, 0, -59, 51, 79, -92],
    [274, -438, 0, 0, -339, -203, 506, -744],
    [494, 956, 1798, 2494, 2135, 2607, 658, 1178],
    [-2735, -1286, 710, 2464, 3073, 2520, -23, 19],
    [-2459, -764, 1301, 2829, 3023, 2029, -23, 10],
    [-2772, -2549, 146, 2807, 2623, -87, -25, 4]
  ]],
  ["5.1", "b2168b1b08f2e6e825ee88d6290b66617aa5bdbb582638dcbae38fbb6da293c8", [
    [44, -62, 0, 0, 6, -25, -44, 36],
    [274, -438, 0, 0, 221, 162, 508, -665],
    [494, 956, 1798, 2494, 2758, 2959, 699, 1296],
    [-2735, -1286, 710, 2464, 3058, 2483, -5, 69],
    [-2459, -764, 1301, 2829, 3000, 1986, 7, 67],
    [-2772, -2549, 146, 2807, 2623, -5, -27, -103]
  ]]
] as const) for (const frames of [257, 1536]) {
  test(`bundled ffmpeg upmixes ${frames} ${layout} frames to 7.1 with native speaker PCM`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(frames * 6 * 2);
    for (let i = 0; i < frames; i++) for (let c = 0; c < 6; c++) {
      input.writeInt16LE(Math.round(4500 * Math.sin(i * (0.17 + c * 0.013) + c * 0.3)), (i * 6 + c) * 2);
    }
    try {
      await writeFuseFile(fs, "/in", input);
      const filter = `surround=chl_in=${layout}:chl_out=7.1${frames === 1536 ? ":win_size=1024" : ""}`;
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "6",
          "-channel_layout", layout, "-i", "/in", ...(frames === 1536
            ? ["-filter_complex", `[0:a]${filter}[out]`, "-map", "[out]"] : ["-af", filter]),
          "-f", "s16le", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, frames * 8 * 2);
      if (frames === 257) {
        assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      } else {
        for (const [index, frame] of [256, 511, 512, 1023, 1024, 1535].entries()) {
          for (const [channel, expected] of samples[index]!.entries()) {
            const actual = output.readInt16LE((frame * 8 + channel) * 2);
            // Native/Wasm float transforms can round PCM16 one unit apart.
            assert.ok(Math.abs(actual - expected) <= 1,
              `frame ${frame}, channel ${channel}: ${actual}, expected ${expected}`);
          }
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
