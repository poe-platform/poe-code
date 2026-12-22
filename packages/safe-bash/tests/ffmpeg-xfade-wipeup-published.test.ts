import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Rows retained from A in each output frame, recorded with FFmpeg n7.0.2.
// At frame 7, zero progress still retains A's first row; frames 8 and 9 forward B.
for (const [width, height, retainedRows] of [
  [13, 9, [9, 9, 9, 8, 6, 4, 2, 1, 0, 0]],
  [18, 12, [12, 12, 12, 10, 8, 5, 3, 1, 0, 0]]
] as const) {
  test(`bundled ffmpeg wipeup preserves the endpoint row at ${width}x${height}`, async t => {
    const frameBytes = width * height;
    const [first, second] = [0, 1].map(clip => Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => {
      const x = i % width;
      const y = Math.floor(i / width) % height;
      const frame = Math.floor(i / frameBytes);
      return (11 + 37 * x + 43 * y + 17 * frame + 103 * clip) % 256;
    })));
    const expected = Buffer.concat(retainedRows.map((rows, frame) => Buffer.concat([
      first!.subarray(frame * frameBytes, frame * frameBytes + rows * width),
      rows === height ? Buffer.alloc(0) : second!.subarray((frame - 2) * frameBytes + rows * width, (frame - 1) * frameBytes)
    ])));
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a", first!);
    await writeFuseFile(fs, "/b", second!);
    const inputOptions = ["-f", "rawvideo", "-framerate", "5", "-pixel_format", "gray", "-video_size", `${width}x${height}`];
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", ...inputOptions, "-i", "/a", ...inputOptions, "-i", "/b",
        "-filter_complex", "[0:v][1:v]xfade=transition=wipeup:duration=1:offset=0.4",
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
