import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 YUV420P output; tests need no native executable.
for (const [rate, sampleRate, duration, sha256] of [
  [10, 8000, 0.2, "509349366748094e7ae2342deba6aef56c68add32c6a33f6a01e04ed8c2205c3"],
  [5, 16000, 0.4, "0a2ec70d639fed63dc08d82ad88ff1b7ff2c1f57cf720da024031c9ba41301bb"]
] as const) {
  test(`bundled avsynctest preserves ${rate} fps markers and ${sampleRate} Hz audio through source EOF`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i",
        `avsynctest=s=320x180:fr=${rate}:sr=${sampleRate}:a=0.5:p=1:dl=1:d=${duration}[out0][out1]`,
        "-map", "0:v", "-f", "rawvideo", "/video", "-map", "0:a", "-f", "s16le", "/audio"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const video = await readFuseFile(fs, "/video");
    assert.equal(video.length, 2 * 320 * 180 * 3 / 2);
    assert.equal(createHash("sha256").update(video).digest("hex"), sha256);
    const audio = await readFuseFile(fs, "/audio");
    assert.equal(audio.length, sampleRate * duration * 2);
    assert.ok(audio.some(byte => byte !== 0), "the audio output contains the sync tone");
  });
}
