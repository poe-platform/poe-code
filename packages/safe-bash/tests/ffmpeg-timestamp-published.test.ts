import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg sets Matroska creation time for the selected output without changing packets", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const pcm = Buffer.from("00000100ffff0200feff0300fdff0400", "hex");
  await writeFuseFile(fs, "/pcm", pcm);
  await writeFuseFile(fs, "/subtitles", new TextEncoder().encode("1\n00:00:00,000 --> 00:00:01,000\nFirst\n"));
  let stdout = "", stderr = "", checks = 0, reserved = 0, peak = 0;
  const context = {
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
  const ffmpeg = createFfmpegCommand();
  const input = await ffmpeg.execute({ ...context,
    args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/pcm",
      "-f", "srt", "-i", "/subtitles", "-map", "0", "-map", "1", "-c", "copy",
      "-metadata", "title=ORIGINAL", "-f", "matroska", "/in"] });
  assert.equal(input.exitCode, 0, stderr);
  const original = await readFuseFile(fs, "/in");
  const result = await ffmpeg.execute({ ...context,
    args: ["-v", "error", "-i", "/in", "-map", "0", "-c", "copy",
      "-timestamp", "2020-02-03T04:05:06Z", "-f", "matroska", "/dated",
      "-map", "0", "-c", "copy", "-f", "matroska", "/plain"] });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "");
  assert.equal(reserved, 0);
  let originalPackets: unknown, originalStreams: unknown;
  for (const path of ["/in", "/dated", "/plain"]) {
    stdout = "";
    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-show_packets", "-show_data_hash", "sha256", "-show_entries",
        "format_tags=creation_time,title:stream=codec_name:packet=stream_index,pts,dts,duration,size,data_hash",
        "-of", "json", path] });
    assert.equal(probe.exitCode, 0, stderr);
    const metadata = JSON.parse(stdout);
    // Recorded native FFmpeg 7.0.2 behavior: absent by default, UTC with six fractional digits when set.
    assert.equal(metadata.format.tags.creation_time, path === "/dated" ? "2020-02-03T04:05:06.000000Z" : undefined);
    assert.equal(metadata.format.tags.title, "ORIGINAL");
    if (path === "/in") {
      originalPackets = metadata.packets;
      originalStreams = metadata.streams;
      assert.deepEqual(originalStreams, [{ codec_name: "pcm_s16le" }, { codec_name: "subrip" }]);
      assert.equal(metadata.packets.length, 2);
    } else {
      assert.deepEqual(metadata.packets, originalPackets);
      assert.deepEqual(metadata.streams, originalStreams);
    }
    assert.equal(reserved, 0);
  }
  assert.deepEqual(await readFuseFile(fs, "/in"), original);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/pcm")), pcm);
  assert.ok(checks > 1);
  assert.ok(peak > original.length);
});
