import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 reports MPEG-4 for both compatible AVI FourCCs.
for (const tag of ["FMP4", "XVID"]) {
  test(`bundled ffmpeg preserves -vtag ${tag} when encoding MPEG-4 AVI`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.alloc(16 * 16 * 3 / 2 * 2, 128));
    let stderr = "", stdout = "", reserved = 0, checks = 0;
    const context = {
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
    };
    const encoded = await createFfmpegCommand().execute({
      ...context, command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-framerate", "5", "-i", "/in", "-c:v", "mpeg4", "-vtag", tag,
        "-pix_fmt", "yuv420p", "-bitexact", "-f", "avi", "/out"]
    });
    assert.equal(encoded.exitCode, 0, stderr);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
    const probed = await createFfprobeCommand().execute({
      ...context, command: "ffprobe", args: ["-show_streams", "-of", "json", "/out"]
    });
    assert.equal(probed.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    const { streams } = JSON.parse(stdout);
    assert.equal(streams.length, 1);
    assert.equal(streams[0].codec_name, "mpeg4");
    assert.equal(streams[0].codec_tag_string, tag);
    assert.equal(streams[0].nb_frames, "2");
  });
}
