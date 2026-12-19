import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

function frames(width: number, height: number, count: number, seed: number): Buffer {
  return Buffer.from(Array.from({ length: count }, (_, frame) =>
    Array.from({ length: width * height }, (_, pixel) => [
      (seed + frame * 41 + pixel * 13) % 256,
      (seed + frame * 41 + pixel * 13 + 29) % 256,
      (seed + frame * 41 + pixel * 13 + 58) % 256, 255
    ]).flat()).flat());
}

// FFmpeg framesync holds the latest secondary PTS <= the main PTS, then repeats at EOF.
for (const [mainRate, overlayRate, overlayCount, indices, pipe] of [
  [4, 2, 2, [0, 0, 1, 1, 1, 1], false],
  [2, 4, 4, [0, 2, 3, 3], true],
  [4, 3, 4, [0, 0, 1, 2, 3, 3], true],
  [4, 4, 2, [0, 1, 1, 1], false]
] as const) {
  test(`bundled overlay selects ${overlayRate} fps frames on a ${mainRate} fps timeline from ${pipe ? "13-byte stdin" : "files"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const main = frames(4, 3, indices.length, 17);
    const overlay = frames(2, 2, overlayCount, 93);
    const expected = Buffer.from(main);
    for (let frame = 0; frame < indices.length; frame++) {
      for (let row = 0; row < 2; row++) {
        const start = indices[frame]! * 16 + row * 8;
        expected.set(overlay.subarray(start, start + 8), frame * 48 + row * 16);
      }
    }
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/main.raw", main);
      await writeFuseFile(fs, "/overlay.raw", overlay);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "4x3",
          "-framerate", String(mainRate), "-i", pipe ? "pipe:0" : "/main.raw",
          "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "2x2",
          "-framerate", String(overlayRate), "-i", "/overlay.raw",
          "-filter_complex", "[0:v][1:v]overlay=x=0:y=0:format=rgb,split[pixels][timing]",
          "-map", "[pixels]", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "rawvideo", "/out.raw",
          "-map", "[timing]", "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "framehash", "pipe:1"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: pipe ? (async function* () {
          for (let offset = 0; offset < main.length; offset += 13) yield main.subarray(offset, offset + 13);
        })() : toByteSource(""),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
      const timing = Buffer.concat(stdout).toString().trim().split("\n");
      assert.ok(timing.includes(`#tb 0: 1/${mainRate}`));
      assert.deepEqual(timing.filter(line => !line.startsWith("#")).map(line =>
        line.split(",").slice(0, 5).map(value => Number(value.trim()))),
      indices.map((_, index) => [0, index, index, 1, 48]));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/main.raw")), frames(4, 3, indices.length, 17));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/overlay.raw")), frames(2, 2, overlayCount, 93));
      assert.deepEqual(main, frames(4, 3, indices.length, 17));
      assert.deepEqual(overlay, frames(2, 2, overlayCount, 93));
    } finally {
      await fs.destroy();
    }
  });
}
