import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { parseMkv } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-subtitle-heartbeat.json" with { type: "json" };

test("bundled ffmpeg splits buffered subtitles at mapped video keyframes", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    for (const heartbeat of [false, true]) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-fix_sub_duration", "-i", "/in",
          "-map", "0:v", "-map", "0:s", "-c:v", "copy", "-c:s", "srt",
          ...(heartbeat ? ["-fix_sub_duration_heartbeat:v"] : []), "-t", "6", "-bitexact", "-f", "matroska", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = parseMkv(await readFuseFile(fs, "/out"));
      // Recorded FFmpeg 7.0.2: five 1-second cues with heartbeat, none without.
      assert.deepEqual(output.tracks.filter(track => track.type === "subtitle")
        .flatMap(track => track.samples.map(sample => [sample.pts / track.timescale,
          sample.duration / track.timescale, new TextDecoder().decode(sample.data)])), fixture.expected[heartbeat ? 1 : 0]);
    }
  } finally { await fs.destroy(); }
});
