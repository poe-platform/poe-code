import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import fixture from "./fixtures/ffprobe-lrc-metadata.json" with { type: "json" };

// FFprobe 7.0.2 metadata recording: cue timestamps do not declare duration or frame count.
// The bundled upstream runtime uses microsecond ticks; preserve its packet output.
test("bundled FFprobe omits undeclared LRC metadata and preserves packet timing", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(fixture.input);
  try {
    await writeFuseFile(fs, "/in.lrc", input);
    for (const format of [[], ["-f", "lrc"]]) {
      let stdout = "", stderr = "", checks = 0;
      const cpu = process.cpuUsage();
      const result = await createFfprobeCommand({ limits: {
        memoryBytes: 64 * 1024 * 1024, maxInputBytes: 1024, maxOutputBytes: 4096, timeoutMs: 5000
      } }).execute({ command: "ffprobe", args: ["-v", "error", ...format, "-count_packets",
        "-show_entries", "stream=index,codec_name,codec_type,time_base,start_pts,start_time,duration_ts,duration,nb_frames,nb_read_packets:" +
          "format=format_name,start_time,duration:format_tags=title,artist:" +
          "packet=codec_type,stream_index,pts,pts_time,duration,duration_time,size,data_hash",
        "-show_data_hash", "md5", "-of", "json", "/in.lrc"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() {
          checks++;
          const used = process.cpuUsage(cpu);
          assert.ok(used.user + used.system < 5_000_000, "keeps CPU usage below five seconds");
        }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.ok(checks > 1, "checks the execution budget during probing");
      assert.deepEqual(JSON.parse(stdout), fixture.expected);
      assert.deepEqual(await readFuseFile(fs, "/in.lrc"), input);
    }
  } finally { await fs.destroy(); }
});
