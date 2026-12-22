import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: codec-qualified avpresets change MPEG-4/AVI bytes.
const input = readFileSync(new URL("./fixtures/ffmpeg-bitrate-alias.yuv", import.meta.url));
const args = ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
  "-framerate", "5", "-i", "/in", "-c:v", "mpeg4"];
const outputArgs = ["-pix_fmt", "yuv420p", "-bitexact", "-f", "avi", "/out"];

for (const reference of [
  { name: "audit2", bitrate: 2000, bytes: 7032, sha256: "994be75cc5eda5a169b24ccec53733ec5babfcd6056fc0539840801066833d62" },
  { name: "audit20", bitrate: 20000, bytes: 7152, sha256: "0a2d206357718744557bfc438d6f518931ed5e3762583cadcbe831ea7b489f23" }
]) {
  test(`bundled ffmpeg loads codec-qualified ${reference.name}.avpreset and matches native encoding`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, `/mpeg4-${reference.name}.avpreset`, new TextEncoder().encode(`b=${reference.bitrate}\n`));
    // -pre uses AVCONV_DATADIR and avpreset, independently of the ffpreset path.
    await writeFuseFile(fs, `/${reference.name}.ffpreset`, new TextEncoder().encode("b=invalid\n"));
    let stdout = "", stderr = "", checks = 0, reserved = 0, peak = 0;
    const context = { command: "ffmpeg", fs, cwd: "/", env: { AVCONV_DATADIR: "/", FFMPEG_DATADIR: "/" },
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
      args: [...args, "-pre", reference.name, ...outputArgs] });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, reference.bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), reference.sha256);
    assert.ok(checks > 1, "checks the budget during encoding");
    assert.ok(peak > input.length + output.length, "accounts for runtime and output memory");
    assert.equal(reserved, 0);

    stderr = "";
    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-show_entries", "stream=codec_name,profile,codec_tag_string,width,height,r_frame_rate,nb_frames", "-of", "json", "/out"] });
    assert.equal(probe.exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(stdout).streams, [{ codec_name: "mpeg4", profile: "Simple Profile",
      codec_tag_string: "FMP4", width: 16, height: 16, r_frame_rate: "5/1", nb_frames: "8" }]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
  });
}

test("bundled ffmpeg rejects a missing avpreset even when an ffpreset exists", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/audit2.ffpreset", new TextEncoder().encode("b=2000\n"));
  let stderr = "";
  const result = await createFfmpegCommand().execute({ command: "ffmpeg", fs, cwd: "/",
    env: { AVCONV_DATADIR: "/", FFMPEG_DATADIR: "/" }, signal: AbortSignal.timeout(10000),
    args: [...args, "-pre", "audit2", ...outputArgs], stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("Preset audit2 specified, but could not be opened."), stderr);
});
