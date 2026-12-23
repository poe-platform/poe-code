import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixture from "./fixtures/ffprobe-stl-metadata.json" with { type: "json" };

// Recorded FFprobe 7.0.2: cue extents do not declare STL duration or frame count.
test("bundled FFprobe preserves observed STL timing without declaring duration or frame count", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(fixture.input);
  try {
    await writeFuseFile(fs, "/in.stl", input);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: {
      memoryBytes: 64 * 1024 * 1024, maxInputBytes: 1024, maxOutputBytes: 4096, timeoutMs: 5000
    } }).execute({ command: "ffprobe", args: ["-v", "error", "-f", "stl", "-count_packets",
      "-show_entries", "stream=index,codec_name,codec_type,time_base,start_pts,start_time,duration_ts,duration,nb_frames,nb_read_packets:" +
        "format=format_name,start_time,duration:" +
        "packet=codec_type,stream_index,pts,pts_time,duration,duration_time,size",
      "-of", "json", "/in.stl"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), fixture.expected);
    assert.deepEqual(await readFuseFile(fs, "/in.stl"), input);
  } finally { await fs.destroy(); }
});
