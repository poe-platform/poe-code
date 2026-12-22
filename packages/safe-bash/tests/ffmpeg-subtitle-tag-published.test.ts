import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// Native FFmpeg 7.0.2: MP4 accepts tx3g; MOV preserves tx3g versus text.
const input = new TextEncoder().encode("1\n00:00:00,000 --> 00:00:02,000\nFirst\n\n"
  + "2\n00:00:01,500 --> 00:00:03,000\nSecond\n\n"
  + "3\n00:00:03,500 --> 00:00:04,500\nThird\n");

for (const [format, tag] of [["mp4", "tx3g"], ["mov", "tx3g"], ["mov", "text"]] as const) {
  test(`bundled ffmpeg preserves -stag ${tag} in ${format} subtitles`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "", checks = 0, reserved = 0, peak = 0;
    const context = { command: "ffmpeg", fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    };
    const result = await createFfmpegCommand().execute({ ...context,
      args: ["-v", "error", "-f", "srt", "-i", "/in", "-c:s", "mov_text", "-stag", tag, "-f", format, "/out"] });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    const output = await readFuseFile(fs, "/out");
    assert.ok(checks > 1, "checks the budget during encoding");
    assert.ok(peak > input.length + output.length, "accounts for runtime memory");
    assert.equal(reserved, 0);

    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-v", "error", "-show_entries", "stream=codec_name,codec_type,codec_tag_string,duration,nb_frames", "-of", "json", "/out"] });
    assert.equal(probe.exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(stdout).streams, [{ codec_name: "mov_text", codec_type: "subtitle",
      codec_tag_string: tag, duration: "4.500000", nb_frames: "5" }]);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.equal(reserved, 0);
  });
}
