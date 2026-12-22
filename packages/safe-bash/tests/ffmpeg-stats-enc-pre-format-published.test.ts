import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2-static records 0@0 and 1@1 for two unchanged 8x8 yuv420p frames.
const input = Buffer.from(Array.from({ length: 192 }, (_, index) => index % 96));

for (const formatFirst of [false, true]) {
  test(`bundled ffmpeg formats pre-encoding stats ${formatFirst ? "before" : "after"} the destination`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    const destination = ["-stats_enc_pre", "/side"];
    const format = ["-stats_enc_pre_fmt", "{n}@{pts}"];
    let stdout = "", stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: 131072 } }).execute({
      command: "ffmpeg",
      args: ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
        "-framerate", "2", "-i", "/in", ...(formatFirst ? [...format, ...destination] : [...destination, ...format]),
        "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    assert.equal(Buffer.from(await readFuseFile(fs, "/side")).toString(), "0@0\n1@1\n");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}
