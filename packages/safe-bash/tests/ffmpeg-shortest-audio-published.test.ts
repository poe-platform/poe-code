import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg preserves complete audio packets at the shortest mapped stream", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/long", new Uint8Array(8000 * 2));
  await writeFuseFile(fs, "/short", new Uint8Array(2000 * 2));
  let stdout = "", stderr = "";
  const context = { fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
  const result = await createFfmpegCommand().execute({ ...context, command: "ffmpeg",
    args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/long",
      "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/short",
      "-map", "0:a", "-map", "1:a", "-c:a", "pcm_s16le", "-shortest", "-t", "1.2", "/out.mkv"] });
  assert.equal(result.exitCode, 0, stderr);
  const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
    args: ["-v", "error", "-show_packets", "-show_entries", "packet=stream_index,pts,duration,size", "-of", "json", "/out.mkv"] });
  assert.equal(probe.exitCode, 0, stderr);
  // Native FFmpeg 7.0.2 admits three 512-sample packets in stream 0 and
  // three 512-sample packets plus its original 464-sample packet in stream 1.
  const { packets } = JSON.parse(stdout);
  for (const stream of [0, 1]) {
    assert.deepEqual(packets.filter((packet: { stream_index: number }) => packet.stream_index === stream), [
      { stream_index: stream, pts: 0, duration: 64, size: "1024" },
      { stream_index: stream, pts: 64, duration: 64, size: "1024" },
      { stream_index: stream, pts: 128, duration: 64, size: "1024" },
      ...(stream === 1 ? [{ stream_index: stream, pts: 192, duration: 58, size: "928" }] : [])
    ]);
  }
});
