import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

const input = new TextEncoder().encode(
  "1\n00:00:00,000 --> 00:00:02,000\nFirst\n\n" +
  "2\n00:00:01,500 --> 00:00:03,000\nSecond\n\n" +
  "3\n00:00:03,500 --> 00:00:04,500\nThird\n"
);

// FFmpeg 7.0.2 recordings: these presets select different Matroska subtitle
// codecs while preserving all three packets and the 4.5-second duration.
for (const [preset, codec] of [["srt", "subrip"], ["ass", "ass"]] as const) {
  test(`bundled ffmpeg loads -spre ${preset} from the virtual filesystem`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, `/${preset}.ffpreset`, new TextEncoder().encode(`scodec=${preset}\n`));
    let stdout = "", stderr = "", reserved = 0, peak = 0, checks = 0;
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
      args: ["-v", "error", "-f", "srt", "-i", "/in", "-spre", preset, "-f", "matroska", "/out"] });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(stdout, "");
    assert.ok(checks > 0, "checks the execution budget");
    assert.ok(peak > input.length, "accounts for runtime memory");
    assert.equal(reserved, 0, "releases encoding memory");

    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-v", "error", "-count_packets", "-show_entries",
        "stream=codec_name,codec_type,nb_read_packets:format=duration", "-of", "json", "/out"] });
    assert.equal(probe.exitCode, 0, stderr);
    const metadata = JSON.parse(stdout);
    assert.deepEqual(metadata.streams, [{ codec_name: codec, codec_type: "subtitle", nb_read_packets: "3" }]);
    assert.equal(metadata.format.duration, "4.500000");
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.equal(reserved, 0, "releases probe memory");
  });
}

test("bundled ffmpeg rejects a missing subtitle preset", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({ command: "ffmpeg", fs, cwd: "/",
    env: { FFMPEG_DATADIR: "/" }, signal: AbortSignal.timeout(10000),
    args: ["-v", "error", "-f", "srt", "-i", "/in", "-spre", "missing", "-f", "matroska", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("File for preset 'missing' not found"), stderr);
  await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
});
