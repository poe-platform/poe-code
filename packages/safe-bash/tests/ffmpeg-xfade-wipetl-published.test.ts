import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Top-left rectangle sizes retained from A in each frame, recorded with
// FFmpeg n7.0.2. The zero-progress frame keeps one pixel before forwarding B.
for (const [width, height, rectangles] of [
  [13, 9, [[13, 9], [13, 9], [13, 9], [11, 8], [8, 6], [6, 4], [3, 2], [1, 1], [0, 0], [0, 0]]],
  [18, 12, [[18, 12], [18, 12], [18, 12], [15, 10], [11, 8], [8, 5], [4, 3], [1, 1], [0, 0], [0, 0]]]
] as const) {
  test(`bundled ffmpeg wipetl preserves the endpoint corner at ${width}x${height}`, async t => {
    const frameBytes = width * height;
    const [first, second] = [0, 1].map(clip => Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => {
      const x = i % width;
      const y = Math.floor(i / width) % height;
      const frame = Math.floor(i / frameBytes);
      return (11 + 37 * x + 43 * y + 17 * frame + 103 * clip) % 256;
    })));
    const expected = Buffer.concat(rectangles.map(([columns, rows], frame) =>
      Buffer.from(Array.from({ length: frameBytes }, (_, i) =>
        i % width < columns && Math.floor(i / width) < rows
          ? first![frame * frameBytes + i]!
          : second![(frame - 2) * frameBytes + i]!))));
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a", first!);
    await writeFuseFile(fs, "/b", second!);
    const inputOptions = ["-f", "rawvideo", "-framerate", "5", "-pixel_format", "gray", "-video_size", `${width}x${height}`];
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", ...inputOptions, "-i", "/a", ...inputOptions, "-i", "/b",
        "-filter_complex", "[0:v][1:v]xfade=transition=wipetl:duration=1:offset=0.4",
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, frameBytes * 10);
    assert.equal(output[7 * frameBytes], 130);
    assert.deepEqual(output, expected);
    assert.deepEqual(output.subarray(0, frameBytes * 2), first!.subarray(0, frameBytes * 2));
    assert.deepEqual(output.subarray(frameBytes * 8), second!.subarray(frameBytes * 6));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), first);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), second);
  });
}
