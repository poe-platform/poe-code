import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: eight 16x16 YUV420P frames at 5 fps.
// Named and explicit-file presets produce identical AVI bytes at each bitrate.
const input = readFileSync(new URL("./fixtures/ffmpeg-bitrate-alias.yuv", import.meta.url));
const references = [
  { options: ["-vpre", "audit2"], bytes: 7032, sha256: "994be75cc5eda5a169b24ccec53733ec5babfcd6056fc0539840801066833d62" },
  { options: ["-fpre", "/audit2.ffpreset"], bytes: 7032, sha256: "994be75cc5eda5a169b24ccec53733ec5babfcd6056fc0539840801066833d62" },
  { options: ["-vpre", "audit20"], bytes: 7152, sha256: "0a2d206357718744557bfc438d6f518931ed5e3762583cadcbe831ea7b489f23" },
  { options: ["-fpre", "/audit20.ffpreset"], bytes: 7152, sha256: "0a2d206357718744557bfc438d6f518931ed5e3762583cadcbe831ea7b489f23" },
  { options: [], bytes: 7152, sha256: "dc0ac01dd906635ce7b17a6576cac7ccc00b3805aa7b91fabd1356d3f8cb013f" }
];

for (const reference of references) {
  test(`bundled ffmpeg video preset ${reference.options.join(" ") || "omitted"} matches native`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/audit2.ffpreset", new TextEncoder().encode("b=2000\n"));
    await writeFuseFile(fs, "/audit20.ffpreset", new TextEncoder().encode("b=20000\n"));
    let stderr = "", stdout = "", checks = 0, reserved = 0, peak = 0;
    const context = {
      command: "ffmpeg", fs, cwd: "/", env: { FFMPEG_DATADIR: "/" }, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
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
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-framerate", "5", "-i", "/in", "-c:v", "mpeg4", ...reference.options,
        "-pix_fmt", "yuv420p", "-bitexact", "-f", "avi", "/out"] });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, reference.bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), reference.sha256);
    assert.ok(checks > 1, "checks the budget during encoding");
    assert.ok(peak > input.length + output.length, "accounts for runtime and output memory");
    assert.equal(reserved, 0, "releases encoding memory");

    stderr = "";
    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-show_entries", "stream=codec_name,profile,codec_tag_string,width,height,r_frame_rate,nb_frames", "-of", "json", "/out"] });
    assert.equal(probe.exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(stdout).streams, [{ codec_name: "mpeg4", profile: "Simple Profile",
      codec_tag_string: "FMP4", width: 16, height: 16, r_frame_rate: "5/1", nb_frames: "8" }]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0, "releases probe memory");
  });
}
