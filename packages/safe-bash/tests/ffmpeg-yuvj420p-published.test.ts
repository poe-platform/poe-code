import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-yuvj420p.json" with { type: "json" };

for (const reference of recorded.cases) {
  test(`bundled ffmpeg writes full-range yuvj420p at ${reference.size}x${reference.size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const pixels = reference.size * reference.size;
    const input = Buffer.concat(recorded.frameValues.map(value => Buffer.alloc(pixels * 3, value)));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size",
        `${reference.size}x${reference.size}`, "-framerate", "4", "-i", "/in", "-vf", "null",
        "-fps_mode", "passthrough", "-pix_fmt", "yuvj420p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, Buffer.from(reference.outputBase64, "base64"));
    const frameBytes = pixels + 2 * Math.ceil(reference.size / 2) ** 2;
    assert.equal(output.length, frameBytes * recorded.frameValues.length);
    for (const [frame, value] of recorded.frameValues.entries()) {
      assert.deepEqual(output.subarray(frame * frameBytes, frame * frameBytes + pixels), Buffer.alloc(pixels, value));
      assert.deepEqual(output.subarray(frame * frameBytes + pixels, (frame + 1) * frameBytes), Buffer.alloc(frameBytes - pixels, 128));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
  });
}
